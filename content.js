/**
 * WMD - Web Media Downloader
 * Content Script - Page Metadata Scraper
 * 
 * Responsibilities:
 * - Scrape video metadata from DOM (title, thumbnail, duration)
 * - Detect <video> elements and their properties
 * - Clean and format scraped values
 * - Apply duration validation filter
 */

// ============================================
// Configuration
// ============================================

const CONTENT_CONFIG = {
    // Minimum duration filter (5 seconds)
    MIN_DURATION_SECONDS: 5,

    // Site-specific title suffixes to remove
    TITLE_SUFFIXES: [
        ' - YouTube',
        ' - Vimeo',
        ' - Twitch',
        ' - Dailymotion',
        ' - Watch',
        ' - Video',
        ' | Facebook',
        ' | Twitter',
        ' | X',
        ' - Netflix',
        ' - Prime Video',
        ' - Disney+'
    ]
};

// ============================================
// Utility Functions
// ============================================

/**
 * Clean title by removing site-specific suffixes
 * @param {string} title - Raw title string
 * @returns {string} Cleaned title
 */
function cleanTitle(title) {
    if (!title) return 'Unknown';

    let cleaned = title.trim();

    // Remove notification counts first (e.g., "(1) Video Title" -> "Video Title")
    cleaned = cleaned.replace(/^\(\d+\)\s+/, '');

    // Remove common suffixes
    for (const suffix of CONTENT_CONFIG.TITLE_SUFFIXES) {
        if (cleaned.endsWith(suffix)) {
            cleaned = cleaned.slice(0, -suffix.length).trim();
        }
    }

    // Truncate very long titles
    if (cleaned.length > 200) {
        cleaned = cleaned.substring(0, 197) + '...';
    }

    return cleaned || 'Unknown';
}

/**
 * Format duration in seconds to human-readable string
 * @param {number} seconds - Duration in seconds
 * @returns {string} Formatted duration (e.g., "12:34" or "1:23:45")
 */
function formatDuration(seconds) {
    if (!seconds || seconds < 0) return '';

    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const secs = Math.floor(seconds % 60);

    if (hours > 0) {
        return `${hours}:${minutes.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
    }
    return `${minutes}:${secs.toString().padStart(2, '0')}`;
}

/**
 * Check if a URL is valid and absolute
 * @param {string} url - URL to validate
 * @returns {boolean}
 */
function isValidUrl(url) {
    if (!url) return false;
    try {
        new URL(url);
        return url.startsWith('http://') || url.startsWith('https://');
    } catch {
        return false;
    }
}

/**
 * Make relative URL absolute
 * @param {string} url - Potentially relative URL
 * @returns {string} Absolute URL or empty string
 */
function makeAbsolute(url) {
    if (!url) return '';
    try {
        return new URL(url, window.location.href).href;
    } catch {
        return '';
    }
}

// ============================================
// Metadata Extraction Functions
// ============================================

/**
 * Extract best available title from the page
 * @returns {string}
 */
function extractTitle() {
    // Priority 1: Specific video title elements (site-specific)
    const videoTitleSelectors = [
        // YouTube
        'h1.ytd-video-primary-info-renderer',
        'h1.ytd-watch-metadata',
        '#title h1',
        'yt-formatted-string.ytd-video-primary-info-renderer',

        // Vimeo
        '.vp-title-header h1',
        '.clip-title',

        // Twitch
        'h2[data-a-target="stream-title"]',

        // Twitter/X
        '[data-testid="tweetText"]',

        // General video players
        '.video-title',
        '.player-title',
        '[class*="video-title"]',
        '[class*="player-title"]',
        '[data-video-title]',

        // Media elements with title attribute
        'video[title]',
        '[class*="video"] [title]'
    ];

    for (const selector of videoTitleSelectors) {
        try {
            const element = document.querySelector(selector);
            if (element) {
                const text = element.getAttribute('title') || element.textContent;
                if (text && text.trim().length > 0) {
                    return cleanTitle(text);
                }
            }
        } catch {
            // Selector may be invalid
        }
    }

    // Priority 2: Open Graph title
    const ogTitle = document.querySelector('meta[property="og:title"]');
    if (ogTitle?.content) {
        return cleanTitle(ogTitle.content);
    }

    // Priority 3: Twitter card title
    const twitterTitle = document.querySelector('meta[name="twitter:title"]');
    if (twitterTitle?.content) {
        return cleanTitle(twitterTitle.content);
    }

    // Priority 4: Document title
    return cleanTitle(document.title);
}

/**
 * Extract best available thumbnail URL
 * @returns {string}
 */
function extractThumbnail() {
    // Priority 1: Video poster attribute
    const videoElements = document.querySelectorAll('video');
    for (const video of videoElements) {
        if (video.poster && isValidUrl(video.poster)) {
            return video.poster;
        }
    }

    // Priority 2: Open Graph image
    const ogImage = document.querySelector('meta[property="og:image"]');
    if (ogImage?.content) {
        const url = makeAbsolute(ogImage.content);
        if (isValidUrl(url)) return url;
    }

    // Priority 3: Twitter card image
    const twitterImage = document.querySelector('meta[name="twitter:image"]');
    if (twitterImage?.content) {
        const url = makeAbsolute(twitterImage.content);
        if (isValidUrl(url)) return url;
    }

    // Priority 4: Schema.org thumbnailUrl
    const schemaScripts = document.querySelectorAll('script[type="application/ld+json"]');
    for (const script of schemaScripts) {
        try {
            const data = JSON.parse(script.textContent);
            const thumbnail = findSchemaThumbail(data);
            if (thumbnail && isValidUrl(thumbnail)) return thumbnail;
        } catch {
            // Invalid JSON
        }
    }

    // Priority 5: Video player thumbnail elements (site-specific)
    const thumbSelectors = [
        '.video-thumbnail img',
        '.player-poster',
        '[class*="thumbnail"] img',
        '[class*="poster"]'
    ];

    for (const selector of thumbSelectors) {
        try {
            const element = document.querySelector(selector);
            if (element) {
                const src = element.src || element.getAttribute('data-src');
                if (src && isValidUrl(makeAbsolute(src))) {
                    return makeAbsolute(src);
                }
            }
        } catch {
            // Selector may be invalid
        }
    }

    return '';
}

/**
 * Find thumbnail in Schema.org JSON-LD data
 * @param {Object} data - Parsed JSON-LD object
 * @returns {string|null}
 */
function findSchemaThumbail(data) {
    if (!data) return null;

    // Direct thumbnailUrl
    if (data.thumbnailUrl) {
        return Array.isArray(data.thumbnailUrl) ? data.thumbnailUrl[0] : data.thumbnailUrl;
    }

    // Thumbnail object
    if (data.thumbnail) {
        if (typeof data.thumbnail === 'string') return data.thumbnail;
        if (data.thumbnail.url) return data.thumbnail.url;
    }

    // VideoObject or ClipObject
    if (data['@type'] === 'VideoObject' || data['@type'] === 'ClipObject') {
        return data.thumbnailUrl || (data.thumbnail && data.thumbnail.url);
    }

    // Check @graph array
    if (data['@graph'] && Array.isArray(data['@graph'])) {
        for (const item of data['@graph']) {
            const result = findSchemaThumbail(item);
            if (result) return result;
        }
    }

    return null;
}

/**
 * Extract video duration from DOM elements
 * @returns {number} Duration in seconds (-1 if not found)
 */
function extractDuration() {
    // Priority 1: Video elements
    const videoElements = document.querySelectorAll('video');
    for (const video of videoElements) {
        if (video.duration && !isNaN(video.duration) && isFinite(video.duration)) {
            return Math.round(video.duration);
        }
    }

    // Priority 2: Schema.org duration
    const schemaScripts = document.querySelectorAll('script[type="application/ld+json"]');
    for (const script of schemaScripts) {
        try {
            const data = JSON.parse(script.textContent);
            const duration = findSchemaDuration(data);
            if (duration > 0) return duration;
        } catch {
            // Invalid JSON
        }
    }

    // Priority 3: Meta tags
    const metaDuration = document.querySelector('meta[property="video:duration"]');
    if (metaDuration?.content) {
        const seconds = parseInt(metaDuration.content, 10);
        if (!isNaN(seconds) && seconds > 0) return seconds;
    }

    // Priority 4: Data attributes
    const durationAttrs = ['data-duration', 'data-video-duration', 'duration'];
    for (const attr of durationAttrs) {
        const element = document.querySelector(`[${attr}]`);
        if (element) {
            const value = element.getAttribute(attr);
            const seconds = parseDurationString(value);
            if (seconds > 0) return seconds;
        }
    }

    return -1;
}

/**
 * Find duration in Schema.org JSON-LD data
 * @param {Object} data - Parsed JSON-LD object
 * @returns {number} Duration in seconds (0 if not found)
 */
function findSchemaDuration(data) {
    if (!data) return 0;

    // Direct duration (ISO 8601 format: PT1H23M45S)
    if (data.duration) {
        return parseIsoDuration(data.duration);
    }

    // VideoObject
    if (data['@type'] === 'VideoObject' && data.duration) {
        return parseIsoDuration(data.duration);
    }

    // Check @graph array
    if (data['@graph'] && Array.isArray(data['@graph'])) {
        for (const item of data['@graph']) {
            const result = findSchemaDuration(item);
            if (result > 0) return result;
        }
    }

    return 0;
}

/**
 * Parse ISO 8601 duration format (PT1H23M45S)
 * @param {string} duration - ISO duration string
 * @returns {number} Duration in seconds
 */
function parseIsoDuration(duration) {
    if (!duration) return 0;

    const match = duration.match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
    if (match) {
        const hours = parseInt(match[1] || '0', 10);
        const minutes = parseInt(match[2] || '0', 10);
        const seconds = parseInt(match[3] || '0', 10);
        return hours * 3600 + minutes * 60 + seconds;
    }

    // Try plain seconds
    const seconds = parseInt(duration, 10);
    if (!isNaN(seconds)) return seconds;

    return 0;
}

/**
 * Parse various duration string formats
 * @param {string} str - Duration string (e.g., "1:23:45", "123", "PT1H23M")
 * @returns {number} Duration in seconds
 */
function parseDurationString(str) {
    if (!str) return 0;

    // Try ISO 8601
    const isoResult = parseIsoDuration(str);
    if (isoResult > 0) return isoResult;

    // Try HH:MM:SS or MM:SS format
    const parts = str.split(':').map(Number);
    if (parts.length === 3) {
        return parts[0] * 3600 + parts[1] * 60 + parts[2];
    }
    if (parts.length === 2) {
        return parts[0] * 60 + parts[1];
    }

    // Try plain number
    const seconds = parseFloat(str);
    if (!isNaN(seconds)) return Math.round(seconds);

    return 0;
}

// ============================================
// Video Element Detection
// ============================================

/**
 * Check if a URL is a valid, downloadable HTTP(S) URL
 * STRICTLY filters out: blob:, data:, mediasource:, empty, invalid
 * @param {string} url - URL to validate
 * @returns {boolean}
 */
function isValidDownloadableUrl(url) {
    if (!url || typeof url !== 'string') return false;

    const trimmed = url.trim();
    if (!trimmed) return false;

    // STRICT: Only allow http:// or https:// URLs
    // Block blob:, data:, mediasource:, and any other protocols
    if (!trimmed.startsWith('http://') && !trimmed.startsWith('https://')) {
        return false;
    }

    // Validate URL structure
    try {
        new URL(trimmed);
        return true;
    } catch {
        return false;
    }
}

/**
 * Scan page for video elements and their sources
 * @returns {Array<Object>} Array of detected video info
 */
function scanVideoElements() {
    const videos = [];
    const videoElements = document.querySelectorAll('video');

    for (const video of videoElements) {
        // Get video source
        let src = video.currentSrc || video.src;

        // Check source elements if no direct src
        if (!src) {
            const sourceEl = video.querySelector('source');
            if (sourceEl) {
                src = sourceEl.src;
            }
        }

        if (!src) continue;

        const duration = video.duration || -1;

        // Apply duration filter
        if (duration > 0 && duration < CONTENT_CONFIG.MIN_DURATION_SECONDS) {
            console.log(`[WMD Content] Ignored short video (${duration}s): ${src}`);
            continue;
        }

        videos.push({
            url: src,
            duration: Math.round(duration),
            poster: video.poster || '',
            width: video.videoWidth || 0,
            height: video.videoHeight || 0
        });
    }

    return videos;
}

/**
 * Scan for downloadable video URLs and send to background script
 * This is the fallback path when webRequest doesn't fire for media
 * ONLY sends valid HTTP(S) URLs - strictly filters blob:/data:/mediasource:
 * Reports blob: URLs separately as a flag (external downloaders can't use them)
 */
function detectAndReportVideos() {
    const videoElements = document.querySelectorAll('video');
    const validVideos = [];
    let foundBlobUrl = false;

    for (const video of videoElements) {
        // Resolve the playable source
        let src = video.currentSrc || video.src;

        // Check source elements if no direct src
        if (!src) {
            const sourceEl = video.querySelector('source');
            if (sourceEl) {
                src = sourceEl.src;
            }
        }

        if (!src) continue;

        // Detect blob: URLs separately (stream is active but URL not usable)
        if (src.startsWith('blob:') || src.startsWith('data:') || src.startsWith('mediasource:')) {
            foundBlobUrl = true;
            console.log(`[WMD Content] Blob/data URL detected (not sendable): ${src.substring(0, 50)}...`);
            continue;
        }

        // STRICT FILTER: Only valid HTTP(S) URLs
        if (!isValidDownloadableUrl(src)) {
            console.log(`[WMD Content] Filtered out invalid URL: ${src.substring(0, 50)}...`);
            continue;
        }

        // Duration filter (ignore < 5 seconds)
        const duration = video.duration;
        if (duration && !isNaN(duration) && isFinite(duration) && duration < CONTENT_CONFIG.MIN_DURATION_SECONDS) {
            console.log(`[WMD Content] Filtered short video (${duration}s): ${src}`);
            continue;
        }

        validVideos.push({
            url: src,
            duration: (duration && !isNaN(duration) && isFinite(duration)) ? Math.round(duration) : -1,
            poster: video.poster || '',
            width: video.videoWidth || 0,
            height: video.videoHeight || 0
        });
    }

    // Report blob detection to background (even if no valid URLs found)
    // This tells the UI: "A stream is active, but you may have missed the manifest request"
    if (foundBlobUrl) {
        chrome.runtime.sendMessage({ type: 'blobDetected' }).catch(() => { });
    }

    // Send valid HTTP(S) videos to background for processing
    if (validVideos.length > 0) {
        console.log(`[WMD Content] Detected ${validVideos.length} valid HTTP(S) video(s), sending to background`);

        chrome.runtime.sendMessage({
            type: 'detectedVideos',
            videos: validVideos,
            pageUrl: window.location.href,
            metadata: {
                title: extractTitle(),
                thumbnail: extractThumbnail()
            }
        }).catch(err => {
            console.log('[WMD Content] Could not send to background:', err.message);
        });
    }

    return validVideos;
}

// ============================================
// Main Scrape Function
// ============================================

/**
 * Scrape all available metadata from the page
 * @returns {Object} Scraped metadata
 */
function scrapeMetadata() {
    const title = extractTitle();
    const thumbnail = extractThumbnail();
    const duration = extractDuration();
    const videoElements = scanVideoElements();

    console.log('[WMD Content] Scraped metadata:', {
        title,
        thumbnail: thumbnail ? '(found)' : '(not found)',
        duration,
        videoCount: videoElements.length
    });

    return {
        title,
        thumbnail,
        duration,
        videoElements,
        pageUrl: window.location.href,
        timestamp: Date.now()
    };
}

// ============================================
// Message Handling
// ============================================

/**
 * Listen for messages from background script
 */
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    const { type } = message;

    switch (type) {
        case 'scrapeMetadata':
            try {
                const metadata = scrapeMetadata();
                sendResponse({
                    success: true,
                    ...metadata
                });
            } catch (error) {
                console.error('[WMD Content] Scrape error:', error);
                sendResponse({
                    success: false,
                    error: error.message
                });
            }
            break;

        case 'getVideoElements':
            try {
                const videos = scanVideoElements();
                sendResponse({
                    success: true,
                    videos
                });
            } catch (error) {
                sendResponse({
                    success: false,
                    error: error.message
                });
            }
            break;

        case 'triggerDetection':
            // Background requesting a fresh detection scan
            try {
                const detected = detectAndReportVideos();
                sendResponse({ success: true, count: detected.length });
            } catch (error) {
                sendResponse({ success: false, error: error.message });
            }
            break;

        case 'ping':
            // Simple health check
            sendResponse({ success: true, ready: true });
            break;

        default:
            sendResponse({ success: false, error: 'Unknown message type' });
    }

    // Return true to indicate async response
    return true;
});

// ============================================
// Initialization & Continuous Detection
// ============================================

console.log('[WMD Content] Content script loaded on:', window.location.href);

/**
 * Run detection and send to background
 */
function runDetection() {
    detectAndReportVideos();
}

// Initial detection after page load
if (document.readyState === 'complete') {
    // Page already loaded - run detection with slight delay
    setTimeout(runDetection, 500);
} else {
    // Wait for page load
    window.addEventListener('load', () => {
        setTimeout(runDetection, 500);
    });
}

// Re-run detection periodically to catch dynamically loaded videos
// This handles SPAs and lazy-loaded content
let detectionInterval = null;
let detectionCount = 0;
const MAX_DETECTION_RUNS = 10; // Stop after 10 runs (about 30 seconds)

function startPeriodicDetection() {
    if (detectionInterval) return;

    detectionInterval = setInterval(() => {
        detectionCount++;
        if (detectionCount >= MAX_DETECTION_RUNS) {
            clearInterval(detectionInterval);
            detectionInterval = null;
            console.log('[WMD Content] Stopping periodic detection');
            return;
        }
        runDetection();
    }, 3000); // Every 3 seconds
}

// Start periodic detection
startPeriodicDetection();

// Also detect on visibility change (user returns to tab)
document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
        runDetection();
    }
});

