// Initialize browser compatibility checks
window.BrowserCompatibility.initializeCompatibilityChecks();

/*
 * `options.text` is the engine's own labels, already translated. The engine draws no chrome of
 * its own any more, so the block mostly goes unread; it stays because the contract
 * (`docs/engine-api.md` §1) has it, and an engine that did draw its own controls would need it.
 */
const ENGINE_TEXT_KEYS = ['toggleSound', 'toggleThumbnails', 'toggleOutline', 'previousPage',
    'nextPage', 'toggleFullscreen', 'zoomIn', 'zoomOut', 'toggleHelp', 'singlePageMode',
    'doublePageMode', 'downloadPDFFile', 'gotoFirstPage', 'gotoLastPage', 'play', 'pause',
    'share', 'mailSubject', 'mailBody', 'loading'];

function engineText() {
    const text = {};
    ENGINE_TEXT_KEYS.forEach((key) => { text[key] = ZayaT('engine.' + key); });
    return text;
}

// Constants - now centralized in app-state.js for single source of truth
const DEFAULT_PDF_URL = window.appState.constructor.getDefaultPdfUrl();

/** The open document, through the one facade over the engine (see docs/engine-api.md). */
function currentBook() {
    return window.ZayaBook ? window.ZayaBook.current : null;
}

/*
 * Both the reading direction and the stiff-page setting are load-time options of the engine, so
 * changing either closes the document and opens it again on the same page.
 */
function reopenOnSamePage(rtlMode, reason) {
    const book = currentBook();
    if (!book || isCurrentlyLoading) return;

    const currentPdf = window.appState.get('currentPdf');
    const pdfId = window.ZayaCurrentDocKey();
    const currentPage = book.activePage || 1;

    book.dispose();
    emptyFlipbookContainer();

    loadFlipbook(currentPdf, rtlMode, currentPage, pdfId)
        .catch((err) => console.error(`Failed to reopen after the ${reason} change:`, err));
}

// Subscribe to AppState changes for RTL and PDF updates
window.appState.subscribe('isRTL', (newValue) => {
    const book = currentBook();
    if (!book || isCurrentlyLoading) return;
    // Already reading that way: nothing to reopen for.
    if (book.direction === (newValue ? 'rtl' : 'ltr')) return;
    console.log('AppState RTL change detected, reloading flipbook for direction sync');
    reopenOnSamePage(newValue, 'reading-direction');
});

/*
 * Stiff pages are a load-time option of the engine (`hard`, honoured by both the WebGL and the
 * CSS renderers), so a change reopens the document on the same page, exactly as RTL does.
 */
window.appState.subscribe('hardCover', () => {
    reopenOnSamePage(window.appState.get('isRTL'), 'stiff-page');
});

/** The stage the engine paints into; emptied before every load. */
function flipbookContainer() {
    return document.getElementById('flipbookContainer');
}
function emptyFlipbookContainer() {
    const host = flipbookContainer();
    if (host) host.replaceChildren();
}
function removeLoadingOverlay() {
    const overlay = document.getElementById('loadingOverlay');
    if (overlay) overlay.remove();
}
function fadeOutLoadingOverlay() {
    if (window.ZayaLoadingOverlay) window.ZayaLoadingOverlay.hide();
    else removeLoadingOverlay();
}

let isCurrentlyLoading = false;
// Once a document has been shown, a failed load reports an error instead of silently swapping in the default.
let hasLoadedOnce = false;
function failOrFallback(kind, pdfUrl, rtlMode) {
    isCurrentlyLoading = false;
    removeLoadingOverlay();
    // A device with no network cannot reach the default document either, so say so at once.
    if (navigator.onLine === false && kind !== 'password' && !String(pdfUrl).startsWith('blob:')) kind = 'offline';
    // The default is tried at most once: when it is the one that failed, or the reader has a book
    // open already, or the file only needs its password taken off, the card is the answer.
    if (hasLoadedOnce || kind === 'password' || kind === 'offline' || pdfUrl === DEFAULT_PDF_URL) {
        showDocumentError(kind, pdfUrl);
        if (window.ZayaPanel && window.ZayaPanel.close) window.ZayaPanel.close();
        return;
    }
    Toastify({ text: ZayaT("doc.fallbackToast"), duration: 4000, gravity: "bottom", position: "right", backgroundColor: "#f59e0b" }).showToast();
    loadFlipbook(DEFAULT_PDF_URL, rtlMode, 1, window.ZayaDocKey(DEFAULT_PDF_URL, 'url'));
}
let loadingStartedAt = 0;

/** Whether the error card is already up for this source, so a later check does not rewrite it. */
function errorShownFor(pdfUrl) {
    const box = document.getElementById('docErrorState');
    return !!box && !box.hidden && box.dataset.errorSource === String(pdfUrl);
}

/** The engine reports a document it could not open; pdf.js names a password-protected one. */
function engineFailed(error, pdfUrl, rtlMode) {
    if (pdfUrl !== window.appState.get('currentPdf') || errorShownFor(pdfUrl)) return;
    failOrFallback(error && error.name === 'PasswordException' ? 'password' : 'unreachable', pdfUrl, rtlMode);
}

// Safety net: release the lock if a load never reported back.
setInterval(() => {
    if (isCurrentlyLoading && Date.now() - loadingStartedAt > 30000) {
        console.warn('Safety check: isCurrentlyLoading was stuck, resetting...');
        isCurrentlyLoading = false;
    }
}, 15000);

/**
 * Pre-flight check to see if a URL is reachable
 * @param {string} url - URL to check
 * @returns {Promise<boolean>}
 */
async function isUrlReachable(url) {
    if (!url) return false;
    if (url.startsWith('blob:')) return true; // Blob URLs are local and expected to be valid during session

    try {
        // HEAD keeps the pre-flight cheap. With no-cors the status is opaque, so "did not throw"
        // is the only signal available here; a real failure is caught by the load watchdog below.
        await fetch(url, { method: 'HEAD', mode: 'no-cors' });
        return true;
    } catch (error) {
        console.warn('URL pre-flight check failed:', url, error);
        return false;
    }
}

// Function to load the flipbook
async function loadFlipbook(pdfUrl, rtlMode, page, pdfId) {
    if (isCurrentlyLoading) {
        console.log('Already loading a PDF, skipping concurrent request');
        return;
    }
    isCurrentlyLoading = true;
    hideDocumentError();
    loadingStartedAt = Date.now();

    // Validate PDF URL
    if (!pdfUrl || pdfUrl.trim() === '') {
        console.error('Invalid PDF URL provided to loadFlipbook');
        handleLoadingError(ZayaT("doc.invalidUrlProvided"));
        return;
    }

    // Pre-flight check for remote URLs (skip for default PDF to avoid CORS issues)
    if (!pdfUrl.startsWith('blob:') && pdfUrl !== DEFAULT_PDF_URL) {
        const isReachable = await isUrlReachable(pdfUrl);
        if (!isReachable) {
            console.log('PDF URL unreachable');
            failOrFallback('unreachable', pdfUrl, rtlMode);
            return;
        }
    }

    var options = {
        height: "100%",
        paddingTop: 56,   // keep the page clear of the app header
        paddingBottom: 40,
        duration: 480,
        backgroundColor: "#2F2D2F",
        direction: rtlMode ? 'rtl' : 'ltr',
        hard: window.appState.get('hardCover') || 'none', // 'none' | 'cover' | 'all'
        zoomChange: function (isZoomed) {
            document.body.style.overflow = isZoomed ? "hidden" : "auto";
        },
        text: engineText(),
        openPage: page || 1,
        pdfId: pdfId || pdfUrl,
        onReady: function(book) {
            hasLoadedOnce = true;
            hideDocumentError();
            if (window.ZayaLocalDocs && pdfUrl !== DEFAULT_PDF_URL) {
                const isLocal = pdfUrl.startsWith('blob:');
                // The entry is keyed by the document key; the name is what the reader sees.
                window.ZayaLocalDocs.touch({
                    key: isLocal ? (pdfId || '') : (pdfId || pdfUrl),
                    type: isLocal ? 'local' : 'url',
                    name: isLocal ? (window.appState.get('currentPdfName') || 'Local PDF') : pdfUrl,
                    size: isLocal ? (window.appState.get('currentPdfSize') || 0) : 0
                });
            }
            if (book) console.log('PDF loaded successfully with', book.pageCount, 'pages');
            applyDocumentTitle(book, pdfUrl);
            // Remembered More-menu choices first, so an explicit ?mode= still wins over them.
            if (window.ZayaBookPrefs) window.ZayaBookPrefs.applyTo(book);
            if (window.ZayaUrlOptions) window.ZayaUrlOptions.applyToBook(book);
        },
    };

    emptyFlipbookContainer();
    if (window.ZayaNavigator && window.ZayaNavigator.reset) window.ZayaNavigator.reset();

    // Clean up the previous document exactly once. Reloading the same document (RTL toggle)
    // must keep its blob: URL alive; switching documents revokes it.
    const previous = currentBook();
    if (previous) {
        const sameSource = previous.source === pdfUrl;
        window.memoryManager.cleanupPDF({ revokeBlobs: !sameSource });
    }

    // Add error handling for PDF loading
    let book = null;
    try {
        // load.js is the only caller of ZayaBook.create; every other module works from
        // ZayaBook.current (see docs/engine-api.md).
        book = window.ZayaBook.create('#flipbookContainer', pdfUrl, options);

        if (book) {
            book.failure.then((error) => {
                if (error && currentBook() === book) engineFailed(error, pdfUrl, rtlMode);
            });
            window.memoryManager.registerResource({
                url: pdfUrl,
                dispose: () => {
                    try {
                        // The facade's teardown removes the engine's side panels wherever the
                        // Navigator moved them, releases the pdf.js document and stops rendering.
                        book.dispose();
                        emptyFlipbookContainer();
                    } catch (e) {
                        console.error('Error disposing flipbook:', e);
                    }
                }
            }, 'pdf');
        }

    // Add fallback logic for when flipbook fails to load after initialization
    setTimeout(() => {
        // Runs whether or not the loading lock is still held: what matters is what is on screen.
        if (pdfUrl === window.appState.get('currentPdf')) {
            const host = flipbookContainer();
            const stageText = host ? host.textContent : '';
            const hasDFlipContent = !!(host && host.querySelector(".zn-stage canvas, .zn-page"));
            const hasError = !!(host && host.querySelector('[style*="color: red"]')) ||
                             stageText.includes("could not be opened") ||
                             stageText.includes("Not Found") ||
                             stageText.includes("Error loading PDF");

            if ((hasError || !hasDFlipContent) && pdfUrl !== DEFAULT_PDF_URL && !errorShownFor(pdfUrl)) {
                console.log('Fallback triggered by watchdog');
                failOrFallback(hasError ? 'cors' : 'unreachable', pdfUrl, rtlMode);
            } else if (!hasError && hasDFlipContent) {
                // Loading finished successfully, clear overlay just in case
                fadeOutLoadingOverlay();
                isCurrentlyLoading = false;
                hasLoadedOnce = true;
            }
        }
    }, 7000); // Increased timeout slightly for better stability

    } catch (error) {
        console.error('Error initializing flipbook:', error);
        isCurrentlyLoading = false;
        
        // Clear any loading overlays
        removeLoadingOverlay();

        if (pdfUrl !== DEFAULT_PDF_URL) {
            failOrFallback('unreachable', pdfUrl, rtlMode);
        } else {
            handleLoadingError(ZayaT("doc.defaultFailed"));
        }
        return;
    }

    // Update global PDF context
    updatePdfContext(pdfUrl, pdfId);

    if (book) {
        book.updateUi();
        book.resize();
    }
    isCurrentlyLoading = false;
}

/* Document error overlay: one heading, one sentence, two ways out. */
function showDocumentError(kind, source) {
    let box = document.getElementById('docErrorState');
    if (!box) {
        box = document.createElement('div');
        box.id = 'docErrorState';
        box.className = 'doc-error';
        box.setAttribute('role', 'alert');
        document.body.appendChild(box);
    }
    box.replaceChildren();
    const h = document.createElement('h2');
    h.textContent = ZayaT('doc.errorTitle');
    const p = document.createElement('p');
    const fromThisDevice = String(source || '').startsWith('blob:');
    const messages = {
        password: 'doc.errorPassword',
        offline: 'doc.errorOffline',
        cors: 'doc.errorCors',
        invalid: 'doc.errorInvalid'
    };
    p.textContent = ZayaT(messages[kind] || (fromThisDevice ? 'doc.errorFile' : 'doc.errorUnreachable'));
    const src = document.createElement('p');
    src.className = 'doc-error-source';
    src.textContent = source && !String(source).startsWith('blob:') ? String(source) : '';
    const actions = document.createElement('div');
    actions.className = 'doc-error-actions';
    const retry = document.createElement('button');
    retry.type = 'button'; retry.textContent = ZayaT('action.tryAgain');
    retry.addEventListener('click', () => {
        hideDocumentError();
        if (source) loadFlipbook(source, window.appState.get('isRTL'), 1, window.ZayaDocKey(source, 'url')).catch(() => {});
    });
    const other = document.createElement('button');
    other.type = 'button'; other.className = 'primary'; other.textContent = ZayaT('doc.openAnother');
    other.addEventListener('click', () => {
        hideDocumentError();
        if (window.ZayaPanel && window.ZayaPanel.open) window.ZayaPanel.open('Document');
        const input = document.getElementById('pdfUrl');
        if (input) setTimeout(() => input.focus(), 250);
    });
    if (source) actions.appendChild(retry);
    actions.appendChild(other);
    box.append(h, p, src, actions);
    box.dataset.errorKind = kind || '';
    box.dataset.errorSource = source ? String(source) : '';
    box.hidden = false;
    const loading = document.getElementById('docLoadingState');
    if (loading) loading.hidden = true;
    // The message must be visible: close whatever sheet is covering the stage.
    if (window.ZayaPanel && window.ZayaPanel.close) window.ZayaPanel.close();
    if (window.ZayaNavigator && window.ZayaNavigator.close) window.ZayaNavigator.close();
}
function hideDocumentError() {
    const box = document.getElementById('docErrorState');
    if (box) box.hidden = true;
}
// The error state is a full screen of prose: redraw it when the language changes under it.
document.addEventListener('zaya:languageChanged', () => {
    const box = document.getElementById('docErrorState');
    if (box && !box.hidden) showDocumentError(box.dataset.errorKind, box.dataset.errorSource);
});

window.ZayaDocumentError = showDocumentError;
window.ZayaHideDocumentError = hideDocumentError;

function handleLoadingError(message) {
    showDocumentError('unreachable', window.appState.get('currentPdf'));
    Toastify({
        text: message,
        duration: 4000,
        gravity: "bottom",
        position: "right",
        backgroundColor: "#ef4444"
    }).showToast();
    isCurrentlyLoading = false;
}

 // Function to update PDF context globally
function updatePdfContext(pdfUrl, pdfId) {
    let pdfType = 'url';
    let pdfName = '';

    if (pdfUrl.startsWith('blob:')) {
        pdfType = 'local';
        // `pdfId` is the document key (name and size); the name the reader sees is kept in state
        // by whoever opened the file.
        pdfName = window.appState.get('currentPdfName') || 'Local PDF';
    } else {
        pdfType = 'url';
        try {
            new URL(pdfUrl); // throws for anything that is not a link
            pdfName = window.ValidationUtils.nameFromUrl(pdfUrl);
        } catch (e) {
            pdfName = pdfUrl.substring(0, 50) + '...';
        }
    }

    // AppState.persistToStorage() is the only writer of lastOpenedPDF / lastOpenedPDFType.
    window.appState.updatePdfContext(pdfUrl, pdfType, pdfName);

    if (window.updateCurrentPdfContext) {
        window.updateCurrentPdfContext();
    }

    updatePdfInfoDisplay(pdfName, pdfType);
}

/* ---- The name of the book -------------------------------------------------------------------- */

/**
 * What to call the document on screen. This is a label only: the document's *identity* stays
 * `currentPdfName` (a file's own name, which the document key is built from), and nothing here
 * touches it, so notes, remembered pages and stored copies are unaffected.
 *
 * A PDF usually carries its own title, and that is the name of the book rather than the name of
 * the file it arrived in. Failing that, a link falls back to the file at the end of its path --
 * "war-and-peace.pdf" says far more than the host it was fetched from -- and a file from disk to
 * the name it was picked under.
 */
function cleanMetadataTitle(raw) {
    if (typeof raw !== 'string') return '';
    // A title comes from the document, so it is text of unknown provenance: strip the control
    // characters, collapse the whitespace and keep it to a length a header can show.
    let title = raw.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim();
    // Word and its imitators write "Microsoft Word - report.doc" into the title of a printed PDF.
    title = title.replace(/^Microsoft Word\s*-\s*/i, '').trim();
    if (!title || /^untitled$/i.test(title)) return '';
    return title.length > 120 ? title.slice(0, 119).trimEnd() + '\u2026' : title;
}

/** The file at the end of a link, when the link ends in one. */
function fileNameFromUrl(pdfUrl) {
    try {
        const path = new URL(pdfUrl).pathname;
        const last = decodeURIComponent(path.split('/').filter(Boolean).pop() || '');
        return /\.pdf$/i.test(last) ? last : '';
    } catch (e) {
        return '';
    }
}

/**
 * Read the document's own title, then put the best name available on every element that shows it
 * and in the browser's own title bar. Resolves when it has done so; a document that will not say
 * simply keeps the name it already had.
 */
function applyDocumentTitle(book, pdfUrl) {
    const isLocal = String(pdfUrl || '').startsWith('blob:');
    const fallback = isLocal
        ? (window.appState.get('currentPdfName') || '')
        : (fileNameFromUrl(pdfUrl) || (window.appState.get('currentPdfName') || ''));

    const show = (name) => {
        const shown = name || fallback;
        if (shown) updatePdfInfoDisplay(shown, isLocal ? 'local' : 'url');
        document.title = shown ? `${shown} \u2014 Zaya` : 'Zaya';
    };

    const doc = book && book.pdfDocument;
    if (!doc || typeof doc.getMetadata !== 'function') { show(''); return Promise.resolve(); }
    return doc.getMetadata()
        .then((meta) => show(cleanMetadataTitle(meta && meta.info && meta.info.Title)))
        .catch(() => show(''));
}

function updatePdfInfoDisplay(pdfName, pdfType) {
    const pdfInfoElements = document.querySelectorAll('[data-pdf-info]');
    pdfInfoElements.forEach(element => {
        if (pdfName) {
            element.textContent = pdfName;
            element.setAttribute('data-pdf-type', pdfType);
            element.style.display = '';
        } else {
            element.style.display = 'none';
        }
    });
}

function themeToastColors() {
    const css = getComputedStyle(document.documentElement);
    const pick = (name, fallback) => (css.getPropertyValue(name) || '').trim() || fallback;
    return {
        background: pick('--bg-secondary', '#1f2937'),
        text: pick('--text-primary', '#f9fafb'),
        border: pick('--border-primary', '#374151'),
        shadow: pick('--shadow-primary', '0 8px 24px rgba(0,0,0,0.35)')
    };
}

function showThemedLocalFileToast(filename) {
    const themeColors = themeToastColors();
    const panel = document.getElementById('unifiedPanel');
    const isPanelOpen = !!panel && panel.classList.contains('open');

    // Built from elements: the filename is the reader's own and never goes through markup.
    const body = document.createElement('div');
    body.style.cssText = 'position:relative;padding-right:30px';
    const line = document.createElement('div');
    line.textContent = ZayaT('doc.reselect', { name: filename });
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.id = 'toast-close-btn';
    closeBtn.setAttribute('aria-label', ZayaT('action.dismiss'));
    closeBtn.textContent = '\u00d7';
    closeBtn.style.cssText = 'position:absolute;top:5px;right:5px;background:none;border:none;font-size:16px;' +
        'cursor:pointer;padding:2px;border-radius:50%;width:20px;height:20px;display:flex;align-items:center;' +
        'justify-content:center;opacity:0.7;transition:opacity 0.2s;color:' + themeColors.text;
    body.append(line, closeBtn);

    const toast = Toastify({
        node: body,
        duration: 6000,
        gravity: "bottom",
        position: isPanelOpen ? "left" : "right",
        className: "zaya-local-file-toast",
        style: {
            background: themeColors.background,
            color: themeColors.text,
            border: `1px solid ${themeColors.border}`,
            borderRadius: "8px",
            boxShadow: themeColors.shadow,
            maxWidth: "400px",
            fontFamily: "inherit"
        },
        onClick: function(event) {
            const target = event && event.target ? event.target : null;
            if (target && closeBtn.contains(target)) toast.hideToast();
        }
    });

    toast.showToast();
}

/*
 * Open the first document. Deferred to the end of the current task, as the ready callback it
 * replaces was, so that every script the loader queued has run before the first book is asked for.
 */
function openFirstDocument() {
    var urlParams = new URLSearchParams(window.location.search);
    var rawPdfParam = urlParams.get('pdf');
    var pdfFromUrl = rawPdfParam ? window.ValidationUtils.safePdfUrl(rawPdfParam) : null;
    if (rawPdfParam && !pdfFromUrl) {
        console.warn('Ignoring invalid ?pdf= parameter');
        Toastify({
            text: ZayaT("doc.badPdfParam"),
            duration: 4000,
            gravity: "bottom",
            position: "right",
            backgroundColor: "#f59e0b"
        }).showToast();
    }
    var pageFromUrl = parseInt(urlParams.get('page'), 10);
    if (!isNaN(pageFromUrl) && pageFromUrl < 1) pageFromUrl = 1;

    // AppState already normalised what was stored: a URL for remote documents, a bare
    // filename (with type 'local') for a file the reader picked from disk.
    var storedType = window.appState.get('currentPdfType');
    var storedName = window.appState.get('currentPdfName');
    var storedSize = window.appState.get('currentPdfSize');
    var storedPdf = window.appState.get('currentPdf');

    var pdfToLoad;
    var pdfId;   // page-memory / quotes key for the document actually being shown

    if (pdfFromUrl) {
        pdfToLoad = pdfFromUrl;
        pdfId = window.ZayaDocKey(pdfFromUrl, 'url');
    } else if (storedType === 'local' && storedName) {
        // The blob URL died with the previous page load. If a copy of the file was kept it is
        // reopened from IndexedDB; otherwise show the default and ask for a re-pick. The copy is
        // looked for under the document key first and under the bare filename after it, so a
        // profile written before keys carried the size still finds its file.
        const store = window.ZayaLocalDocs;
        const storedKey = window.ZayaDocKey('', 'local', storedName, storedSize);
        const restore = store
            ? store.getFile(storedKey).then((rec) => (rec || (storedKey === storedName ? null : store.getFile(storedName))))
            : Promise.resolve(null);
        restore.then(function (rec) {
            if (rec && rec.blob) {
                const file = rec.blob;
                const fileUrl = URL.createObjectURL(file);
                const size = Number(file.size) || storedSize || 0;
                window.appState.updatePdfContext(fileUrl, 'local', storedName, size);
                const docKey = store && file instanceof File ? store.keyOf(file) : storedKey;
                const ready = store && file instanceof File ? store.adopt(file).catch(() => docKey) : Promise.resolve(docKey);
                return ready.then((key) => window.getLastPage(key).catch(() => null).then(function (storedPage) {
                    return loadFlipbook(fileUrl, window.appState.get('isRTL'), (!isNaN(pageFromUrl) && pageFromUrl) || storedPage || 1, key);
                }));
            }
            showThemedLocalFileToast(storedName);
            window.appState.updatePdfContext(DEFAULT_PDF_URL, 'url', 'Default PDF');
            const defaultKey = window.ZayaDocKey(DEFAULT_PDF_URL, 'url');
            return window.getLastPage(defaultKey).catch(() => null).then(function (storedPage) {
                return loadFlipbook(DEFAULT_PDF_URL, window.appState.get('isRTL'), storedPage || 1, defaultKey);
            });
        }).catch((err) => console.error('Flipbook failed to start:', err));
        return;
    } else {
        const safeStored = window.ValidationUtils.safePdfUrl(storedPdf);
        pdfToLoad = safeStored || DEFAULT_PDF_URL;
        pdfId = window.ZayaDocKey(pdfToLoad, 'url');
    }

    const startLoad = (page) => loadFlipbook(pdfToLoad, window.appState.get('isRTL'), page, pdfId)
        .catch((err) => console.error('Flipbook failed to start:', err));

    if (!isNaN(pageFromUrl)) {
        startLoad(pageFromUrl);
    } else {
        window.getLastPage(pdfId).then(function(storedPage) {
            startLoad(storedPage || 1);
        }).catch(function() {
            startLoad(1);
        });
    }
}

/*
 * The first book waits for zaya:init, which app.js dispatches once every queued script has run and
 * the presets in the address have been applied. Waiting for the DOM alone was not enough: ?rtl=1
 * sets the reading direction from that same event, and a timeout could win the race, so the book
 * opened left-to-right and the arrow keys turned the wrong way. The inner timeout lets the other
 * listeners of zaya:init -- url-options among them -- finish before anything is opened.
 */
function openWhenReady() {
    setTimeout(() => {
        // A plugin may hold the first book back (a password gate, a share link that has to be
        // checked first): it calls preventDefault on this event and detail.resume() when the reader
        // is allowed in. resume() opens the book once; further calls do nothing.
        let opened = false;
        const resume = () => {
            if (opened) return;
            opened = true;
            openFirstDocument();
        };
        const gate = new CustomEvent('zaya:beforeOpen', { cancelable: true, detail: { resume } });
        if (document.dispatchEvent(gate)) resume();
    }, 0);
}

if (window.ZAYA_INITIALIZED) openWhenReady();
else document.addEventListener('zaya:init', openWhenReady, { once: true });
