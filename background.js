/**
 * WMD - Web Media Downloader (Stream Link Sniffer)
 * Background Service Worker (Manifest V3)
 * 
 * Responsibilities:
 * - Sniff network requests for HLS/DASH manifest URLs
 * - Detect .m3u8 (HLS) and .mpd (DASH) master playlists
 * - NEVER filter manifests by size (they're tiny text files)
 * - Maintain per-tab media cache for popup display
 * - Enable users to COPY stream URLs for external downloaders
 */

// ============================================
// Configuration Constants
// ============================================

const CONFIG = {
    // Minimum size filter (100KB) - ignores tracking pixels and tiny resources
    MIN_SIZE_BYTES: 100 * 1024,

    // Minimum duration filter (5 seconds)
    MIN_DURATION_SECONDS: 5,

    // File extensions to detect
    VIDEO_EXTENSIONS: ['.mp4', '.webm', '.mov', '.mkv', '.avi', '.flv'],
    HLS_EXTENSIONS: ['.m3u8'],
    DASH_EXTENSIONS: ['.mpd'],
    SEGMENT_EXTENSIONS: ['.ts', '.m4s'], // Segments to ignore

    // MIME types to detect
    VIDEO_MIME_TYPES: [
        'video/mp4',
        'video/webm',
        'video/quicktime',
        'video/x-msvideo',
        'video/x-flv',
        'video/x-matroska'
    ],
    HLS_MIME_TYPES: [
        'application/x-mpegurl',
        'application/vnd.apple.mpegurl',
        'audio/x-mpegurl',
        'audio/mpegurl'
    ],
    DASH_MIME_TYPES: [
        'application/dash+xml',
        'video/vnd.mpeg.dash.mpd'
    ]
};

// ============================================
// Media Cache (Per-Tab Storage)
// ============================================

/**
 * Structure: { [tabId]: VideoItem[] }
 * 
 * VideoItem = {
 *   id: string,          // Unique identifier
 *   url: string,         // Primary video URL
 *   type: 'direct' | 'hls' | 'dash',
 *   title: string,       // From content script or "Unknown"
 *   thumbnail: string,   // URL or empty
 *   duration: number,    // Seconds (-1 for live/unknown)
 *   size: number,        // Bytes (0 if unknown)
 *   qualities: QualityVariant[],  // For HLS streams
 *   detectedAt: number,  // Timestamp
 *   pageUrl: string      // Source page URL
 * }
 * 
 * QualityVariant = {
 *   resolution: string,  // e.g., "1080p", "720p"
 *   bandwidth: number,   // Bits per second
 *   url: string          // Variant playlist URL
 * }
 */
const mediaCache = new Map();

// Track seen URLs per tab to avoid duplicates
const seenUrls = new Map();

// Track blob detection per tab (indicates active stream but URL not capturable)
const blobDetected = new Map();

// ============================================
// Utility Functions
// ============================================

/**
 * Generate a unique ID for a media item
 */
function generateId() {
    return `media_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
}

/**
 * Extract file extension from URL (lowercase)
 */
function getExtension(url) {
    try {
        const pathname = new URL(url).pathname;
        const match = pathname.match(/\.([a-z0-9]+)(?:\?|$)/i);
        return match ? `.${match[1].toLowerCase()}` : '';
    } catch {
        return '';
    }
}

/**
 * Extract a normalized key from URL for deduplication
 * This extracts the core video filename, ignoring CDN-specific params
 * Examples:
 *  - "...314205_1080p.mp4" from different CDN URLs with varying params
 *  - "...playlist.m3u8" or "...index.m3u8" from HLS URLs
 */
function getVideoKey(url) {
    try {
        const urlObj = new URL(url);
        const pathname = urlObj.pathname;

        // Extract filename with extension (last segment of path)
        const segments = pathname.split('/').filter(s => s.length > 0);

        // Find the segment containing the video file extension
        for (let i = segments.length - 1; i >= 0; i--) {
            const segment = segments[i];
            // Check for video/stream extensions
            if (/\.(mp4|webm|mov|mkv|avi|flv|m3u8|mpd)(\?|$)/i.test(segment)) {
                // Return filename + a few parent dirs for context
                const contextSegments = segments.slice(Math.max(0, i - 2), i + 1);
                return contextSegments.join('/').toLowerCase();
            }
        }

        // Fallback: use last 3 path segments
        return segments.slice(-3).join('/').toLowerCase();
    } catch {
        // If URL parsing fails, use the full URL as key
        return url;
    }
}

/**
 * Check if URL matches video extensions
 */
function isVideoExtension(url) {
    const ext = getExtension(url);
    return CONFIG.VIDEO_EXTENSIONS.includes(ext);
}

/**
 * Check if URL is an HLS manifest
 */
function isHlsExtension(url) {
    const ext = getExtension(url);
    return CONFIG.HLS_EXTENSIONS.includes(ext);
}

/**
 * Check if URL is a DASH manifest
 */
function isDashExtension(url) {
    const ext = getExtension(url);
    return CONFIG.DASH_EXTENSIONS.includes(ext);
}

/**
 * Extract a human-readable title from URL
 * Falls back to "Video" if no meaningful title can be extracted
 * @param {string} url - Video URL
 * @returns {string} Extracted title
 */
function extractTitleFromUrl(url) {
    try {
        const urlObj = new URL(url);
        const pathname = urlObj.pathname;

        // Get filename from last path segment
        const segments = pathname.split('/').filter(s => s.length > 0);
        if (segments.length === 0) return 'Video';

        let filename = segments[segments.length - 1];

        // Remove file extension
        filename = filename.replace(/\.(mp4|webm|mov|mkv|avi|flv|m3u8|mpd)$/i, '');

        // Remove common technical suffixes (resolution, bitrate, etc.)
        filename = filename.replace(/[_-]?(1080p|720p|480p|360p|240p|4k|hd|sd)$/i, '');
        filename = filename.replace(/[_-]?\d+p$/i, ''); // Any resolution like 2160p
        filename = filename.replace(/[_-]?(h264|h265|hevc|avc|vp9|av1)$/i, '');

        // Replace underscores and hyphens with spaces
        filename = filename.replace(/[_-]+/g, ' ');

        // Remove leading/trailing numbers if they look like IDs
        filename = filename.replace(/^\d{6,}\s?/, ''); // Long numeric IDs at start
        filename = filename.replace(/\s?\d{6,}$/, ''); // Long numeric IDs at end

        // Clean up whitespace
        filename = filename.replace(/\s+/g, ' ').trim();

        // Capitalize first letter of each word
        if (filename.length > 0) {
            filename = filename.split(' ')
                .map(word => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
                .join(' ');
        }

        // If filename is too short or looks like an ID, try parent directory
        if (filename.length < 3 || /^[a-z0-9]+$/i.test(filename)) {
            if (segments.length >= 2) {
                let dirName = segments[segments.length - 2];
                dirName = dirName.replace(/[_-]+/g, ' ').trim();
                if (dirName.length >= 3 && !/^\d+$/.test(dirName)) {
                    return dirName.charAt(0).toUpperCase() + dirName.slice(1);
                }
            }
        }

        return filename || 'Video';
    } catch {
        return 'Video';
    }
}

/**
 * Check if URL is a segment (to ignore)
 */
function isSegmentExtension(url) {
    const ext = getExtension(url);
    return CONFIG.SEGMENT_EXTENSIONS.includes(ext);
}

/**
 * Check MIME type for video content
 */
function isVideoMimeType(contentType) {
    if (!contentType) return false;
    const mime = contentType.split(';')[0].trim().toLowerCase();
    return CONFIG.VIDEO_MIME_TYPES.some(type => mime.includes(type));
}

/**
 * Check MIME type for HLS content
 */
function isHlsMimeType(contentType) {
    if (!contentType) return false;
    const mime = contentType.split(';')[0].trim().toLowerCase();
    return CONFIG.HLS_MIME_TYPES.some(type => mime.includes(type));
}

/**
 * Check MIME type for DASH content
 */
function isDashMimeType(contentType) {
    if (!contentType) return false;
    const mime = contentType.split(';')[0].trim().toLowerCase();
    return CONFIG.DASH_MIME_TYPES.some(type => mime.includes(type));
}

/**
 * Extract Content-Length from response headers
 */
function getContentLength(headers) {
    const header = headers.find(h => h.name.toLowerCase() === 'content-length');
    return header ? parseInt(header.value, 10) : 0;
}

/**
 * Extract Content-Type from response headers
 */
function getContentType(headers) {
    const header = headers.find(h => h.name.toLowerCase() === 'content-type');
    return header ? header.value : '';
}

/**
 * Resolve relative URL against base URL
 */
function resolveUrl(baseUrl, relativeUrl) {
    try {
        return new URL(relativeUrl, baseUrl).href;
    } catch {
        return relativeUrl;
    }
}

/**
 * Parse resolution string to standardized format
 */
function formatResolution(width, height) {
    if (height >= 2160) return '4K';
    if (height >= 1440) return '1440p';
    if (height >= 1080) return '1080p';
    if (height >= 720) return '720p';
    if (height >= 480) return '480p';
    if (height >= 360) return '360p';
    if (height >= 240) return '240p';
    return `${height}p`;
}

// ============================================
// HLS Manifest Parsing
// ============================================

/**
 * Fetch and parse HLS master playlist for quality variants
 * @param {string} manifestUrl - URL of the m3u8 manifest
 * @returns {Promise<{qualities: QualityVariant[], duration: number}>}
 */
async function parseHlsManifest(manifestUrl) {
    const result = {
        qualities: [],
        duration: -1, // -1 indicates live or unknown
        isMasterPlaylist: false
    };

    try {
        // Attempt to fetch the manifest
        const response = await fetch(manifestUrl, {
            method: 'GET',
            credentials: 'omit', // Avoid sending cookies
            mode: 'cors'
        });

        if (!response.ok) {
            console.log(`[WMD] Failed to fetch manifest: ${response.status}`);
            return result;
        }

        const text = await response.text();
        const lines = text.split('\n').map(line => line.trim());

        // Check if this is a master playlist (contains #EXT-X-STREAM-INF)
        const isMasterPlaylist = lines.some(line => line.startsWith('#EXT-X-STREAM-INF'));
        result.isMasterPlaylist = isMasterPlaylist;

        if (isMasterPlaylist) {
            // Parse master playlist for variants
            for (let i = 0; i < lines.length; i++) {
                const line = lines[i];

                if (line.startsWith('#EXT-X-STREAM-INF:')) {
                    // Parse stream info
                    const attrs = parseHlsAttributes(line);
                    const variantUrl = lines[i + 1];

                    if (variantUrl && !variantUrl.startsWith('#')) {
                        const bandwidth = parseInt(attrs.BANDWIDTH || '0', 10);
                        const resolution = attrs.RESOLUTION || '';

                        let height = 0;
                        if (resolution) {
                            const [w, h] = resolution.split('x').map(Number);
                            height = h || 0;
                        }

                        result.qualities.push({
                            resolution: height ? formatResolution(0, height) : `${Math.round(bandwidth / 1000)}kbps`,
                            bandwidth: bandwidth,
                            width: resolution ? parseInt(resolution.split('x')[0]) : 0,
                            height: height,
                            url: resolveUrl(manifestUrl, variantUrl)
                        });
                    }
                }
            }

            // Sort by bandwidth (highest first)
            result.qualities.sort((a, b) => b.bandwidth - a.bandwidth);

            // For master playlists, fetch duration from the first variant
            // Master playlists don't contain #EXTINF, only variants do
            if (result.qualities.length > 0) {
                try {
                    const firstVariantUrl = result.qualities[0].url;
                    console.log(`[WMD] Fetching duration from variant: ${firstVariantUrl}`);

                    const variantResponse = await fetch(firstVariantUrl, {
                        method: 'GET',
                        credentials: 'omit',
                        mode: 'cors'
                    });

                    if (variantResponse.ok) {
                        const variantText = await variantResponse.text();
                        const variantLines = variantText.split('\n');
                        let totalDuration = 0;
                        let hasEndList = false;

                        for (const line of variantLines) {
                            if (line.startsWith('#EXTINF:')) {
                                const match = line.match(/#EXTINF:([0-9.]+)/);
                                if (match) {
                                    totalDuration += parseFloat(match[1]);
                                }
                            }
                            if (line.includes('#EXT-X-ENDLIST')) {
                                hasEndList = true;
                            }
                        }

                        // Only set duration if stream has ENDLIST (not live)
                        if (hasEndList && totalDuration > 0) {
                            result.duration = Math.round(totalDuration);
                            console.log(`[WMD] Stream duration: ${result.duration}s`);
                        }
                    }
                } catch (e) {
                    console.log(`[WMD] Could not fetch variant for duration: ${e.message}`);
                }
            }

        } else {
            // Media playlist - check for duration
            let totalDuration = 0;
            let isLive = false;

            for (const line of lines) {
                if (line.startsWith('#EXTINF:')) {
                    const match = line.match(/#EXTINF:([0-9.]+)/);
                    if (match) {
                        totalDuration += parseFloat(match[1]);
                    }
                }

                // Check for live stream indicators
                if (line.includes('#EXT-X-ENDLIST')) {
                    isLive = false;
                }
                if (line.includes('#EXT-X-PLAYLIST-TYPE:EVENT') || line.includes('#EXT-X-PLAYLIST-TYPE:LIVE')) {
                    isLive = true;
                }
            }

            result.duration = isLive ? -1 : Math.round(totalDuration);

            // For media playlists, add a single quality entry
            result.qualities.push({
                resolution: 'Default',
                bandwidth: 0,
                url: manifestUrl
            });
        }

    } catch (error) {
        // Fail silently - CORS or network issues are expected
        console.log(`[WMD] Could not parse HLS manifest: ${error.message}`);
    }

    return result;
}

/**
 * Parse HLS attribute string into key-value pairs
 * @param {string} line - Line starting with #EXT-X-STREAM-INF:
 * @returns {Object} Parsed attributes
 */
function parseHlsAttributes(line) {
    const attrs = {};
    const attrString = line.replace('#EXT-X-STREAM-INF:', '');

    // Match key=value or key="value" patterns
    const regex = /([A-Z-]+)=(?:"([^"]+)"|([^,]+))/g;
    let match;

    while ((match = regex.exec(attrString)) !== null) {
        const key = match[1];
        const value = match[2] || match[3];
        attrs[key] = value;
    }

    return attrs;
}

// ============================================
// Media Detection Logic
// ============================================

/**
 * Process a detected media URL
 * @param {number} tabId - Browser tab ID
 * @param {string} url - Media URL
 * @param {string} type - 'direct' | 'hls' | 'dash'
 * @param {number} size - Content size in bytes
 * @param {string} pageUrl - Source page URL
 */
async function processMedia(tabId, url, type, size, pageUrl) {
    // Initialize tab cache if needed
    if (!mediaCache.has(tabId)) {
        mediaCache.set(tabId, []);
        seenUrls.set(tabId, new Set());
    }

    // Check for duplicates using normalized video key
    // This catches the same video with different CDN params/query strings
    const seen = seenUrls.get(tabId);
    const videoKey = getVideoKey(url);

    if (seen.has(url) || seen.has(videoKey)) {
        console.log(`[WMD] Duplicate ignored (key: ${videoKey}): ${url}`);
        return;
    }

    // Mark both exact URL and normalized key as seen
    seen.add(url);
    seen.add(videoKey);

    // Create base media item
    // Use URL-based title as default (more accurate for direct videos)
    const mediaItem = {
        id: generateId(),
        url: url,
        type: type,
        title: extractTitleFromUrl(url),
        thumbnail: '',
        duration: -1,
        size: size,
        qualities: [],
        detectedAt: Date.now(),
        pageUrl: pageUrl
    };

    // For HLS, attempt to parse manifest
    if (type === 'hls') {
        console.log(`[WMD] Parsing HLS manifest: ${url}`);
        const hlsData = await parseHlsManifest(url);

        if (hlsData.isMasterPlaylist) {
            // Master playlist - keep it and mark all variants as seen
            console.log(`[WMD] Master playlist detected with ${hlsData.qualities.length} variants`);
            mediaItem.qualities = hlsData.qualities;
            mediaItem.duration = hlsData.duration;

            // Add all variant URLs to seen set to prevent them being detected separately
            for (const quality of hlsData.qualities) {
                if (quality.url && quality.url !== url) {
                    seen.add(quality.url);
                    seen.add(getVideoKey(quality.url));
                    console.log(`[WMD] Pre-marked variant as seen: ${quality.url}`);
                }
            }
        } else {
            // Media playlist (not a master)
            // This could be:
            // 1. A standalone stream (no master) - KEEP IT
            // 2. A variant of a master we already have - already filtered by seenUrls check above
            console.log(`[WMD] Media playlist detected (standalone): ${url}`);
            mediaItem.qualities = [{
                resolution: 'Default',
                bandwidth: 0,
                url: url
            }];
            mediaItem.duration = hlsData.duration;
        }

        // Apply duration filter for non-live streams
        if (hlsData.duration > 0 && hlsData.duration < CONFIG.MIN_DURATION_SECONDS) {
            console.log(`[WMD] Discarded short stream (${hlsData.duration}s): ${url}`);
            return;
        }
    } else if (type === 'dash') {
        // DASH stream - single quality, no parsing (per spec: avoid complexity)
        console.log(`[WMD] DASH stream detected (no parsing): ${url}`);
        mediaItem.qualities = [{
            resolution: 'Original',
            bandwidth: 0,
            url: url
        }];
    } else {
        // Direct video - create single quality entry
        mediaItem.qualities = [{
            resolution: 'Original',
            bandwidth: 0,
            url: url
        }];
    }

    // Add to cache
    const cache = mediaCache.get(tabId);
    cache.push(mediaItem);

    console.log(`[WMD] Media detected: ${type.toUpperCase()} - ${url}`);

    // Update badge
    updateBadge(tabId);

    // Notify popup for realtime update
    chrome.runtime.sendMessage({ type: 'mediaUpdated', tabId }).catch(() => { });

    // Request metadata from content script
    requestMetadata(tabId, mediaItem.id);
}

/**
 * Request metadata scrape from content script
 */
async function requestMetadata(tabId, mediaId) {
    try {
        const response = await chrome.tabs.sendMessage(tabId, {
            type: 'scrapeMetadata'
        });

        if (response && response.success) {
            // Update media item with scraped metadata
            const cache = mediaCache.get(tabId);
            const item = cache.find(m => m.id === mediaId);

            if (item) {
                // For HLS/DASH, URL titles are usually generic (playlist.m3u8)
                // So prefer scraped page titles for streams
                if (response.title) {
                    const scrapedTitle = response.title.trim();
                    const urlTitle = item.title;

                    // Use scraped title if:
                    // 1. Current title is generic ("Video", "Playlist", etc.)
                    // 2. For HLS/DASH streams (they rarely have descriptive URLs)
                    // 3. Scraped title is reasonable length (4-100 chars)
                    const isGenericUrlTitle = ['Video', 'Playlist', 'Index', 'Master'].includes(urlTitle) ||
                        urlTitle.length < 4 ||
                        /^[a-z0-9]+$/i.test(urlTitle);
                    const isStreamType = item.type === 'hls' || item.type === 'dash';
                    const isReasonableLength = scrapedTitle.length >= 4 && scrapedTitle.length <= 100;

                    if (isReasonableLength && (isGenericUrlTitle || isStreamType)) {
                        item.title = scrapedTitle;
                        console.log(`[WMD] Updated title to: ${scrapedTitle}`);
                    }
                }

                // Use any thumbnail we get (most are relevant)
                // Only skip if it's clearly a generic site logo
                if (response.thumbnail && !item.thumbnail) {
                    const thumbUrl = response.thumbnail.toLowerCase();
                    const isGenericLogo = thumbUrl.includes('logo') || thumbUrl.includes('favicon');

                    if (!isGenericLogo) {
                        item.thumbnail = response.thumbnail;
                    }
                }

                // Update duration from content script if we don't have one
                if (response.duration > 0 && item.duration <= 0) {
                    item.duration = response.duration;
                }
            }
        }
    } catch (error) {
        // Content script may not be ready - fail silently
        console.log(`[WMD] Could not get metadata: ${error.message}`);
    }
}

/**
 * Update extension badge with media count
 */
function updateBadge(tabId) {
    const cache = mediaCache.get(tabId);
    const count = cache ? cache.length : 0;

    chrome.action.setBadgeText({
        text: count > 0 ? count.toString() : '',
        tabId: tabId
    });

    chrome.action.setBadgeBackgroundColor({
        color: '#6366f1',
        tabId: tabId
    });
}

// ============================================
// WebRequest Listener
// ============================================

/**
 * Listen for completed network requests to detect media
 */
chrome.webRequest.onHeadersReceived.addListener(
    async (details) => {
        const { tabId, url, responseHeaders, type: resourceType } = details;

        // Ignore requests without a valid tab
        if (tabId < 0) return;

        // Ignore segment files (.ts, .m4s)
        if (isSegmentExtension(url)) {
            return;
        }

        const contentType = getContentType(responseHeaders);
        const contentLength = getContentLength(responseHeaders);

        // Determine media type
        let isVideo = false;
        let isHls = false;
        let isDash = false;

        // Check by extension first (more reliable)
        if (isVideoExtension(url)) {
            isVideo = true;
        } else if (isHlsExtension(url)) {
            isHls = true;
        } else if (isDashExtension(url)) {
            isDash = true;
        }

        // Fall back to MIME type check
        if (!isVideo && !isHls && !isDash) {
            if (isVideoMimeType(contentType)) {
                isVideo = true;
            } else if (isHlsMimeType(contentType)) {
                isHls = true;
            } else if (isDashMimeType(contentType)) {
                isDash = true;
            }
        }

        // Skip if not media
        if (!isVideo && !isHls && !isDash) return;

        // CRITICAL: Apply size filter ONLY for direct videos
        // NEVER filter HLS/DASH manifests - they are tiny text files (1-5KB)
        if (isVideo && contentLength > 0 && contentLength < CONFIG.MIN_SIZE_BYTES) {
            console.log(`[WMD] Ignored small video file (${contentLength} bytes): ${url}`);
            return;
        }

        // Get current tab URL for context
        let pageUrl = '';
        try {
            const tab = await chrome.tabs.get(tabId);
            pageUrl = tab.url || '';
        } catch {
            // Tab may have closed
        }

        // Determine media type string
        let mediaType = 'direct';
        if (isHls) mediaType = 'hls';
        else if (isDash) mediaType = 'dash';

        // Process the media
        await processMedia(
            tabId,
            url,
            mediaType,
            contentLength || 0,
            pageUrl
        );
    },
    { urls: ['<all_urls>'] },
    ['responseHeaders']
);

// ============================================
// Tab Management
// ============================================

/**
 * Clean up cache when tab is closed
 */
chrome.tabs.onRemoved.addListener((tabId) => {
    mediaCache.delete(tabId);
    seenUrls.delete(tabId);
    blobDetected.delete(tabId);
    console.log(`[WMD] Cleared cache for tab ${tabId}`);
});

/**
 * Reset cache when tab navigates to new page + scrape metadata on complete
 */
chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
    if (changeInfo.status === 'loading' && changeInfo.url) {
        // New navigation - clear previous media and blob flag
        mediaCache.set(tabId, []);
        seenUrls.set(tabId, new Set());
        blobDetected.set(tabId, false);
        updateBadge(tabId);
        console.log(`[WMD] Reset cache for tab ${tabId} (navigation)`);
    }

    // Fix: Metadata race condition - scrape metadata when page fully loads
    if (changeInfo.status === 'complete') {
        const cache = mediaCache.get(tabId);
        if (cache && cache.length > 0) {
            // Re-scrape metadata for all detected media items
            console.log(`[WMD] Page complete - refreshing metadata for tab ${tabId}`);
            cache.forEach(item => {
                if (item.title === 'Unknown' || !item.thumbnail) {
                    requestMetadata(tabId, item.id);
                }
            });
            // Notify popup of potential metadata updates
            chrome.runtime.sendMessage({ type: 'mediaUpdated', tabId }).catch(() => { });
        }
    }
});

// ============================================
// Message Handling (Popup & Content Script)
// ============================================

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    const { type, tabId, mediaId, metadata } = message;

    switch (type) {
        case 'getMedia':
            // Popup requesting media list for current tab
            const targetTabId = tabId || sender.tab?.id;
            const cache = mediaCache.get(targetTabId) || [];
            const hasBlobDetected = blobDetected.get(targetTabId) || false;
            sendResponse({ success: true, media: cache, blobDetected: hasBlobDetected });
            break;

        case 'blobDetected':
            // Content script reporting a blob: URL was found (stream active but not capturable)
            if (sender.tab) {
                blobDetected.set(sender.tab.id, true);
                console.log(`[WMD] Blob detected on tab ${sender.tab.id} - stream active but URL not capturable`);
            }
            sendResponse({ success: true });
            break;

        case 'updateMetadata':
            // Content script providing scraped metadata
            if (sender.tab && metadata) {
                const senderTabId = sender.tab.id;
                const senderCache = mediaCache.get(senderTabId);

                if (senderCache && mediaId) {
                    const item = senderCache.find(m => m.id === mediaId);
                    if (item) {
                        if (metadata.title) item.title = metadata.title;
                        if (metadata.thumbnail) item.thumbnail = metadata.thumbnail;
                        if (metadata.duration > 0) item.duration = metadata.duration;
                    }
                }
                sendResponse({ success: true });
            } else {
                sendResponse({ success: false, error: 'Invalid metadata' });
            }
            break;

        case 'refreshScan':
            // Popup requesting a rescan - clear and let natural detection resume
            if (tabId) {
                mediaCache.set(tabId, []);
                seenUrls.set(tabId, new Set());
                updateBadge(tabId);
            }
            // Always send response to prevent popup hang
            sendResponse({ success: true });
            break;

        case 'getStatus':
            // Get detection status for a tab
            const statusTabId = tabId || sender.tab?.id;
            const statusCache = mediaCache.get(statusTabId);
            sendResponse({
                success: true,
                count: statusCache ? statusCache.length : 0,
                isScanning: true // In network observation mode, we're always "scanning"
            });
            break;

        case 'detectedVideos':
            // Content script reporting detected video elements (fallback path)
            // This handles cases where webRequest doesn't fire for media
            if (sender.tab && message.videos && Array.isArray(message.videos)) {
                const senderTabId = sender.tab.id;
                const pageUrl = message.pageUrl || sender.tab.url || '';
                const contentMetadata = message.metadata || {};

                console.log(`[WMD] Received ${message.videos.length} video(s) from content script`);

                // Process each detected video through the standard pipeline
                for (const video of message.videos) {
                    if (video.url) {
                        // Use existing processMedia with metadata hints
                        processMedia(
                            senderTabId,
                            video.url,
                            'direct', // Content script only detects direct playable URLs
                            0, // Size unknown from content script
                            pageUrl
                        ).then(() => {
                            // After processing, try to update with content metadata
                            const cache = mediaCache.get(senderTabId);
                            if (cache) {
                                const item = cache.find(m => m.url === video.url);
                                if (item) {
                                    if (contentMetadata.title && item.title === 'Unknown') {
                                        item.title = contentMetadata.title;
                                    }
                                    if (contentMetadata.thumbnail && !item.thumbnail) {
                                        item.thumbnail = contentMetadata.thumbnail;
                                    }
                                    if (video.duration > 0 && item.duration < 0) {
                                        item.duration = video.duration;
                                    }
                                    if (video.poster && !item.thumbnail) {
                                        item.thumbnail = video.poster;
                                    }
                                }
                            }
                        }).catch(err => {
                            console.log(`[WMD] Error processing content video: ${err.message}`);
                        });
                    }
                }

                sendResponse({ success: true, processed: message.videos.length });
            } else {
                sendResponse({ success: false, error: 'Invalid video data' });
            }
            break;

        default:
            sendResponse({ success: false, error: 'Unknown message type' });
    }

    // Return true to indicate async response
    return true;
});

// ============================================
// Initialization
// ============================================

console.log('[WMD] Background service worker initialized');
console.log('[WMD] Configuration:', CONFIG);
