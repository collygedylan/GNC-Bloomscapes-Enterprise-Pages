/** @param {object[]} items Inventory share rows. @param {string} headerLabel Share heading.
 * @param {object} options Field and photo settings. @returns {string} Share text. */
function formatInventoryItemsText(items, headerLabel = 'SELECTED ROWS', options = {}) {
    const header = options.includeHeader !== false && headerLabel ? `${headerLabel}\n\n` : '';
    const omit = new Set((Array.isArray(options.omitFieldLabels) ? options.omitFieldLabels : [])
        .map(label => String(label || '').trim().toLowerCase()));
    const blocks = (items || []).map(item => inventoryShareTextBlock(item, omit, options.includePhotoUrls === true));
    return (header + blocks.join('\n')).trimEnd();
}

function inventoryShareTextBlock(item, omit, includePhotoUrls) {
    const photos = getInventorySharePhotoEntries(item);
    const identity = getInventoryShareGalleryIdentity(item);
    const lines = [`${identity.title}${identity.lotCode ? ` ${identity.lotCode}` : ''}`];
    for (const field of getInventoryShareFieldRows(item)) {
        if (omit.has(String(field.label || '').trim().toLowerCase())) continue;
        const raw = String(firstNonEmptyValue(field.value, '') || '').trim();
        if (!raw && !field.force) continue;
        const value = field.percent && raw && !raw.includes('%') ? `${raw}%` : raw;
        lines.push(`${field.label}: ${value}`);
        if (isCaliperEmailField(field.label) && hasCaliperEmailValue(value)) lines.push(CALIPER_MEASUREMENT_NOTE);
    }
    if (photos.length) lines.push(`Photos: ${photos.length} photo${photos.length === 1 ? '' : 's'}`);
    if (includePhotoUrls) lines.push(...photos.map(photo => `${photo.label}: ${photo.href}`));
    return lines.join('\n') + '\n';
}
function parseShareEnvelope(body) {
    if (!body.startsWith('AGDATA_SHARE_V1:')) return null;
    try {
        const {text, photos} = JSON.parse(body.slice(16));
        if (typeof text === 'string' && Array.isArray(photos)) {
            return {text, photos: [...new Set(photos.map(directInlinePhotoUrl).filter(Boolean))]};
        }
    } catch {
        return null;
    }
    return null;
}

function replaceInlineShareLink(raw, photos) {
    try {
        const url = new URL(raw);
        const direct = directInlinePhotoUrl(raw);
        if (direct) {
            photos.push(direct);
            return '';
        }
        if (url.protocol !== 'https:' || !window.GncBloomscapesEnvironment?.isPublicHostname(url.hostname)) return raw;
        if (!url.searchParams.has('gallery') && !url.searchParams.has('photo')) return raw;
        const links = [url.searchParams.get('p'), url.searchParams.get('photo')].filter(Boolean).join(',').split(',');
        const allowed = links.map(directInlinePhotoUrl).filter(Boolean);
        if (!allowed.length) return raw;
        photos.push(...allowed);
        return url.searchParams.get('title') || '';
    } catch {
        return raw;
    }
}

/** @param {string} rawBody Chat message body. @returns {{text: string, photos: string[]}} Parsed inline share. */
function parseInlineChatShare(rawBody) {
    const body = String(rawBody || '');
    const envelope = parseShareEnvelope(body);
    if (envelope) return envelope;
    const photos = [];
    const text = body.replace(/https?:\/\/[^\s<>"']+/g, raw => replaceInlineShareLink(raw, photos));
    return {text: text.trim(), photos: [...new Set(photos)]};
}
