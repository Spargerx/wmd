/**
 * WMD Popup Script
 * Connects to background service worker and renders detected media
 */

// ============================================
// DOM Elements
// ============================================
const stateScanning = document.getElementById('state-scanning');
const stateEmpty = document.getElementById('state-empty');
const stateBlobEmpty = document.getElementById('state-blob-empty');
const statePopulated = document.getElementById('state-populated');
const statusDot = document.getElementById('status-dot');
const statusText = document.getElementById('status-text');
const btnRefresh = document.getElementById('btn-refresh');
const btnReloadPage = document.getElementById('btn-reload-page');

// Current tab ID
let currentTabId = null;

// ============================================
// Utility Functions
// ============================================

/**
 * Format duration in seconds to human-readable string
 */
function formatDuration(seconds) {
    if (!seconds || seconds < 0) return 'Live';

    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const secs = Math.floor(seconds % 60);

    if (hours > 0) {
        return `${hours}:${minutes.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
    }
    return `${minutes}:${secs.toString().padStart(2, '0')}`;
}

/**
 * Format file size in bytes to human-readable string
 */
function formatSize(bytes) {
    if (!bytes || bytes <= 0) return '';

    const units = ['B', 'KB', 'MB', 'GB'];
    let size = bytes;
    let unitIndex = 0;

    while (size >= 1024 && unitIndex < units.length - 1) {
        size /= 1024;
        unitIndex++;
    }

    return `${size.toFixed(size < 10 ? 1 : 0)} ${units[unitIndex]}`;
}

/**
 * Escape HTML to prevent XSS
 */
function escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
}

/**
 * Show a specific state and hide others
 */
function showState(state) {
    stateScanning.classList.add('hidden');
    stateEmpty.classList.add('hidden');
    stateBlobEmpty.classList.add('hidden');
    statePopulated.classList.add('hidden');

    if (state === 'scanning') {
        stateScanning.classList.remove('hidden');
        statusDot.classList.add('scanning');
        statusText.textContent = 'Scanning page for media...';
    } else if (state === 'empty') {
        stateEmpty.classList.remove('hidden');
        statusDot.classList.remove('scanning');
        statusText.textContent = '0 videos detected';
    } else if (state === 'blob-empty') {
        stateBlobEmpty.classList.remove('hidden');
        statusDot.classList.remove('scanning');
        statusText.textContent = 'Stream active (blob URL)';
    } else if (state === 'populated') {
        statePopulated.classList.remove('hidden');
        statusDot.classList.remove('scanning');
    }
}

/**
 * Update status text with media count
 */
function updateStatus(count) {
    statusText.textContent = `${count} video${count !== 1 ? 's' : ''} detected`;
}

// ============================================
// Card Rendering
// ============================================

/**
 * Create a media card element
 * UI follows external downloader workflow: Copy URL (primary) + Open in Tab (secondary)
 */
function createMediaCard(media) {
    const article = document.createElement('article');
    article.className = 'media-card';
    article.dataset.mediaId = media.id;

    // Build meta string
    const duration = formatDuration(media.duration);
    const size = formatSize(media.size);
    const metaParts = [duration, size].filter(Boolean);
    // Show stream type for HLS/DASH
    const typeLabel = (media.type === 'hls' || media.type === 'dash') ? media.type.toUpperCase() : '';
    const metaString = metaParts.join(' • ') || typeLabel || 'VIDEO';

    // Build quality options
    let qualityOptions = '';
    if (media.qualities && media.qualities.length > 0) {
        qualityOptions = media.qualities.map((q, i) =>
            `<option value="${i}" ${i === 0 ? 'selected' : ''}>${escapeHtml(q.resolution)}</option>`
        ).join('');
    } else {
        qualityOptions = '<option value="0" selected>Original</option>';
    }

    // Thumbnail HTML
    let thumbHtml = '';
    if (media.thumbnail) {
        thumbHtml = `<img src="${escapeHtml(media.thumbnail)}" alt="Video thumbnail" onerror="this.style.display='none'; this.nextElementSibling.style.display='block';">
            <svg class="placeholder-icon" style="display:none" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
                <polygon points="23 7 16 12 23 17 23 7"/>
                <rect x="1" y="5" width="15" height="14" rx="2" ry="2"/>
            </svg>`;
    } else {
        thumbHtml = `<svg class="placeholder-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
            <polygon points="23 7 16 12 23 17 23 7"/>
            <rect x="1" y="5" width="15" height="14" rx="2" ry="2"/>
        </svg>`;
    }

    article.innerHTML = `
        <div class="card-thumb">${thumbHtml}</div>
        <div class="card-info">
            <h3 class="card-title">${escapeHtml(media.title || 'Unknown')}</h3>
            <p class="card-meta">${escapeHtml(metaString)}</p>
            <select class="quality-select" aria-label="Select quality">${qualityOptions}</select>
        </div>
        <div class="card-actions">
            <!-- Primary: Copy Link (Clipboard Icon) -->
            <button class="action-btn primary" title="Copy Link" aria-label="Copy Link">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <rect x="9" y="9" width="13" height="13" rx="2" ry="2"/>
                    <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>
                </svg>
            </button>
            <!-- Secondary: Open External (External Link Icon) -->
            <button class="action-btn secondary" title="Open in Browser" aria-label="Open in Browser">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>
                    <polyline points="15 3 21 3 21 9"/>
                    <line x1="10" y1="14" x2="21" y2="3"/>
                </svg>
            </button>
        </div>
    `;

    // Attach event listeners
    const qualitySelect = article.querySelector('.quality-select');
    const copyBtn = article.querySelector('.action-btn.primary');
    const openBtn = article.querySelector('.action-btn.secondary');

    // Primary: Copy link action
    copyBtn.addEventListener('click', async () => {
        const selectedIndex = parseInt(qualitySelect.value, 10);
        const quality = media.qualities[selectedIndex] || media.qualities[0];
        const copyUrl = quality?.url || media.url;

        try {
            await navigator.clipboard.writeText(copyUrl);

            // Visual feedback - green success state
            copyBtn.style.background = 'var(--success-color)';
            copyBtn.style.color = 'white';

            setTimeout(() => {
                copyBtn.style.background = '';
                copyBtn.style.color = '';
            }, 1000);
        } catch (err) {
            console.error('Failed to copy:', err);
        }
    });

    // Secondary: Open in background tab (for external download managers like IDM/FDM)
    openBtn.addEventListener('click', () => {
        const selectedIndex = parseInt(qualitySelect.value, 10);
        const quality = media.qualities[selectedIndex] || media.qualities[0];
        const openUrl = quality?.url || media.url;

        // Open in background tab - allows external download managers to intercept
        chrome.tabs.create({ url: openUrl, active: false });
    });

    return article;
}

/**
 * Render all media cards
 * Shows media items immediately - scanning continues in background
 */
function renderMedia(mediaList, blobDetected = false) {
    // If we have media, show it regardless of scanning state
    if (mediaList && mediaList.length > 0) {
        statePopulated.innerHTML = '';

        // Sort by detection time (newest first)
        const sorted = [...mediaList].sort((a, b) => b.detectedAt - a.detectedAt);

        sorted.forEach(media => {
            const card = createMediaCard(media);
            statePopulated.appendChild(card);
        });

        showState('populated');
        updateStatus(sorted.length);
    } else if (blobDetected) {
        // No media but blob detected - show reload prompt
        showState('blob-empty');
    } else {
        // No media, no blob - show empty state
        showState('empty');
    }
}

// ============================================
// Background Communication
// ============================================

/**
 * Fetch media from background script
 */
async function fetchMedia() {
    // Show scanning state immediately
    showState('scanning');
    console.log('[WMD Popup] fetchMedia called');

    // Safety timeout to prevent infinite scanning
    const safetyTimeout = setTimeout(() => {
        console.warn('[WMD Popup] Fetch media timed out after 3s');
        showState('empty');
    }, 3000);

    try {
        // Get current tab
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        console.log('[WMD Popup] Current tab:', tab?.id);

        if (!tab) {
            clearTimeout(safetyTimeout);
            console.log('[WMD Popup] No active tab found');
            showState('empty');
            return;
        }

        currentTabId = tab.id;

        // Request media from background
        console.log('[WMD Popup] Sending getMedia request to background');
        const response = await chrome.runtime.sendMessage({
            type: 'getMedia',
            tabId: currentTabId
        });
        console.log('[WMD Popup] Response from background:', response);

        clearTimeout(safetyTimeout);

        if (response && response.success) {
            // Pass both media and blobDetected to renderMedia
            console.log('[WMD Popup] Calling renderMedia with', response.media?.length || 0, 'items, blobDetected:', response.blobDetected);
            renderMedia(response.media || [], response.blobDetected || false);
        } else {
            console.log('[WMD Popup] Invalid response, showing empty');
            showState('empty');
        }
    } catch (error) {
        clearTimeout(safetyTimeout);
        console.error('[WMD Popup] Error fetching media:', error);

        // If connection failed, background might be asleep or reloading
        // Show empty state so user at least sees something
        showState('empty');
    }
}

/**
 * Request content script to scrape metadata
 */
async function requestMetadataScrape() {
    if (!currentTabId) return;

    try {
        await chrome.tabs.sendMessage(currentTabId, { type: 'scrapeMetadata' });
    } catch (error) {
        // Content script may not be ready
        console.log('Could not request metadata scrape');
    }
}

/**
 * Refresh media detection
 */
async function refreshMedia() {
    showState('scanning');

    try {
        // Clear cache in background
        await chrome.runtime.sendMessage({
            type: 'refreshScan',
            tabId: currentTabId
        });

        // Request content script to scrape
        await requestMetadataScrape();

        // Wait a bit and refetch
        setTimeout(fetchMedia, 1500);
    } catch (error) {
        console.error('Error refreshing:', error);
        fetchMedia();
    }
}

// ============================================
// Event Listeners
// ============================================

// Refresh button (in empty state)
btnRefresh.addEventListener('click', refreshMedia);

// Reload page button (in blob-empty state)
btnReloadPage.addEventListener('click', async () => {
    if (currentTabId) {
        // Reload the page to capture stream manifest URLs
        await chrome.tabs.reload(currentTabId);
        // Close popup - it will reopen with fresh data
        window.close();
    }
});

// Listen for updates from background
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.type === 'mediaUpdated' && message.tabId === currentTabId) {
        fetchMedia();
    }
    return true;
});

// ============================================
// Initialization
// ============================================

// Fetch media immediately on popup open
// Background is always listening - show what's already detected
fetchMedia();
