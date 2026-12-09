/**
 * Memos Hub API Client (Zero-Build ESM)
 * Encapsulates all backend RESTful interactions for Memos, Taxonomy, Entities, and Uploads.
 */

/**
 * Fetch paginated memos stream with optional filters
 */
export async function fetchMemos({
  limit = 50,
  offset = 0,
  perspective = 'all',
  provenance = null,
  entity = null,
  tag = null,
  category = null,
  search = null,
  signal = null
} = {}) {
  let url = `/api/memos?limit=${limit}&offset=${offset}&perspective=${encodeURIComponent(perspective || 'all')}`;
  if (perspective === 'thoughts' && provenance && provenance !== 'all') {
    url += `&provenance=${encodeURIComponent(provenance)}`;
  }
  if (entity) {
    url += `&entity=${encodeURIComponent(entity)}`;
  }
  if (tag) {
    url += `&tag=${encodeURIComponent(tag)}`;
  }
  if (category) {
    url += `&category=${encodeURIComponent(category)}`;
  }
  if (search) {
    url += `&search=${encodeURIComponent(search)}`;
  }

  const res = await fetch(url, signal ? { signal } : {});
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}: ${res.statusText}`);
  }
  return await res.json();
}

/**
 * Fetch single memo by ID
 */
export async function fetchMemo(memoId, signal = null) {
  const res = await fetch(`/api/memos/${encodeURIComponent(memoId)}`, signal ? { signal } : {});
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}: ${res.statusText}`);
  }
  return await res.json();
}

/**
 * Create a new memo
 */
export async function createMemo({ content, category, tags = [], images = [], sourceRef = null, autoTag = false } = {}) {
  const res = await fetch('/api/memos', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      content,
      category,
      tags,
      images,
      sourceRef,
      autoTag
    })
  });
  if (!res.ok) {
    const errData = await res.json().catch(() => ({}));
    throw new Error(errData.error || `HTTP ${res.status}: ${res.statusText}`);
  }
  return await res.json();
}

/**
 * Update existing memo
 */
export async function updateMemo(memoId, { content, category, tags, images, pinned, provenance } = {}) {
  const payload = {};
  if (content !== undefined) payload.content = content;
  if (category !== undefined) payload.category = category;
  if (tags !== undefined) payload.tags = tags;
  if (images !== undefined) payload.images = images;
  if (pinned !== undefined) payload.pinned = pinned;
  if (provenance !== undefined) payload.provenance = provenance;

  const res = await fetch(`/api/memos/${encodeURIComponent(memoId)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  if (!res.ok) {
    const errData = await res.json().catch(() => ({}));
    throw new Error(errData.error || `HTTP ${res.status}: ${res.statusText}`);
  }
  return await res.json();
}

/**
 * Delete a memo
 */
export async function deleteMemo(memoId) {
  const res = await fetch(`/api/memos/${encodeURIComponent(memoId)}`, {
    method: 'DELETE'
  });
  if (!res.ok) {
    const errData = await res.json().catch(() => ({}));
    throw new Error(errData.error || `HTTP ${res.status}: ${res.statusText}`);
  }
  return await res.json();
}

/**
 * Toggle pin state of a memo
 */
export async function togglePinMemo(memoId) {
  const res = await fetch(`/api/memos/${encodeURIComponent(memoId)}/pin`, {
    method: 'POST'
  });
  if (!res.ok) {
    const errData = await res.json().catch(() => ({}));
    throw new Error(errData.error || `HTTP ${res.status}: ${res.statusText}`);
  }
  return await res.json();
}

/**
 * Fetch taxonomy hierarchy and markdown definition
 */
export async function fetchTaxonomy(signal = null) {
  const res = await fetch('/api/memos/taxonomy', signal ? { signal } : {});
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}: ${res.statusText}`);
  }
  return await res.json();
}

/**
 * Update taxonomy via Markdown definition
 */
export async function updateTaxonomyMarkdown(markdownDef) {
  const res = await fetch('/api/memos/taxonomy', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ markdownDef })
  });
  if (!res.ok) {
    const errData = await res.json().catch(() => ({}));
    throw new Error(errData.error || `HTTP ${res.status}: ${res.statusText}`);
  }
  return await res.json();
}

/**
 * Fetch autonomous entity dossier
 */
export async function fetchEntities(signal = null) {
  const res = await fetch('/api/memos/entities', signal ? { signal } : {});
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}: ${res.statusText}`);
  }
  return await res.json();
}

/**
 * Upload image (via base64 dataUrl)
 */
export async function uploadImage(dataUrl, filename = 'screenshot.png') {
  const res = await fetch('/api/memos/upload', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ dataUrl, filename })
  });
  if (!res.ok) {
    const errData = await res.json().catch(() => ({}));
    throw new Error(errData.error || `HTTP ${res.status}: ${res.statusText}`);
  }
  return await res.json();
}

/**
 * Extract OCR text from uploaded image
 */
export async function performOcr(filename, url) {
  const res = await fetch('/api/memos/ocr', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ filename, url })
  });
  if (!res.ok) {
    const errData = await res.json().catch(() => ({}));
    throw new Error(errData.error || `HTTP ${res.status}: ${res.statusText}`);
  }
  return await res.json();
}

/**
 * Trigger AI auto-tagging
 */
export async function aiAutoTag({ content, existingTags = [], images = [] } = {}) {
  const res = await fetch('/api/memos/ai-tag', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content, existingTags, images })
  });
  if (!res.ok) {
    const errData = await res.json().catch(() => ({}));
    throw new Error(errData.error || `HTTP ${res.status}: ${res.statusText}`);
  }
  return await res.json();
}

/**
 * Fetch recent 7-day intel stories mapped to an entity
 */
export async function fetchEntityIntel(entity, days = 7, limit = 10, signal = null) {
  const res = await fetch(`/api/intel/stories?entity=${encodeURIComponent(entity)}&days=${days}&limit=${limit}`, signal ? { signal } : {});
  if (!res.ok) {
    return { success: false, stories: [] };
  }
  return await res.json();
}
