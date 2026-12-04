/* MAP Dar es Salaam Node - team chart portal.
 *
 * View:  index.html            (read-only chart + "Print / Save as PDF")
 * Edit:  index.html?edit       (add / edit / delete / move people and sections)
 *
 * The chart is drawn from team-data.js. Edits are kept as a draft in this
 * browser until you press "Publish to GitHub", which commits a new
 * team-data.js to the repository through the GitHub API.
 */
(() => {
  'use strict';

  // ---------------------------------------------------------------------------
  // Constants & state
  // ---------------------------------------------------------------------------
  const LS = {
    draft: 'mapdar.draft.v1',
    published: 'mapdar.published.v1',
    github: 'mapdar.github.v1',
    print: 'mapdar.print.v1',
  };
  const DEFAULT_GH = {
    owner: 'map-data-engineering',
    repo: 'MAP-DAR-NODE-TEAM-STRUCTURE',
    branch: 'main',
    path: 'team-data.js',
    token: '',
  };
  const PAPER = { A4: [210, 297], A3: [297, 420], Letter: [215.9, 279.4] }; // mm, portrait
  const PHOTO_SIZE = 320; // px, square
  const TITLE_WORDS = /^(dr|prof|mr|mrs|ms|miss|eng|hon|sir|rev)\.?$/i;

  const canEdit = new URLSearchParams(location.search).has('edit');

  let published = null; // what the live site shows
  let data = null;       // what is on screen
  let editing = false;
  let busy = false;
  let undoStack = [];
  let redoStack = [];
  let loadError = '';

  const $ = (sel, root = document) => root.querySelector(sel);

  // ---------------------------------------------------------------------------
  // Small helpers
  // ---------------------------------------------------------------------------
  function el(tag, attrs, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') n.className = v;
      else if (k.startsWith('on') && typeof v === 'function') n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v === true ? '' : v);
    }
    for (const c of kids.flat()) {
      if (c == null || c === false) continue;
      n.append(c instanceof Node ? c : String(c));
    }
    return n;
  }

  const clone = (o) => JSON.parse(JSON.stringify(o));
  const uid = (p) => `${p}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
  const str = (v, fallback = '') => (typeof v === 'string' ? v : v == null ? fallback : String(v));
  const time = (iso) => (iso ? Date.parse(iso) || 0 : 0);
  const newer = (a, b) => time(a) > time(b);

  function readLS(key) {
    try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
  }
  function writeLS(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch { return false; }
  }
  function removeLS(key) {
    try { localStorage.removeItem(key); } catch { /* ignore */ }
  }

  function fmtDate(iso, withTime) {
    const d = new Date(iso);
    if (isNaN(d)) return '';
    const opts = { day: 'numeric', month: 'long', year: 'numeric' };
    if (withTime) Object.assign(opts, { hour: '2-digit', minute: '2-digit' });
    return d.toLocaleString('en-GB', opts);
  }

  function initialsOf(m) {
    if (m.initials) return m.initials.toUpperCase();
    const parts = str(m.name)
      .replace(/[(),]/g, ' ')
      .split(/\s+/)
      .filter((p) => p && !TITLE_WORDS.test(p) && /\p{L}/u.test(p));
    if (!parts.length) return '?';
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }

  // ---------------------------------------------------------------------------
  // Data model
  // ---------------------------------------------------------------------------
  function emptyData() {
    return {
      version: 1,
      updatedAt: null,
      settings: { title: 'Our people', location: '', footer: '' },
      sections: [{ id: 's-smt', title: 'SENIOR MANAGEMENT TEAM (SMT)', leadership: true, members: [] }],
    };
  }

  /** Validate and clean data from team-data.js, an imported file or storage. */
  function normalize(raw) {
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.sections)) {
      throw new Error('This does not look like a team data file (it has no "sections" list).');
    }
    const s = raw.settings || {};
    const ids = new Set();
    const uniq = (id, p) => {
      let v = str(id).trim();
      if (!v || ids.has(v)) v = uid(p);
      ids.add(v);
      return v;
    };
    let hasLead = false;
    return {
      version: 1,
      updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : null,
      settings: {
        title: str(s.title, 'Our people'),
        location: str(s.location),
        footer: str(s.footer),
      },
      sections: raw.sections.filter((x) => x && typeof x === 'object').map((sec) => {
        const out = { id: uniq(sec.id, 's'), title: str(sec.title, 'Untitled section') };
        if (sec.leadership && !hasLead) { out.leadership = true; hasLead = true; }
        out.members = (Array.isArray(sec.members) ? sec.members : [])
          .filter((m) => m && typeof m === 'object')
          .map((m) => {
            const o = { id: uniq(m.id, 'm'), name: str(m.name) };
            if (m.role) o.role = str(m.role);
            if (m.initials) o.initials = str(m.initials).toUpperCase().slice(0, 3);
            if (m.photo) o.photo = str(m.photo);
            return o;
          });
        return out;
      }),
    };
  }

  /** Compare two versions, ignoring the timestamp. */
  const sameContent = (a, b) => {
    const strip = (d) => JSON.stringify({ ...d, updatedAt: null });
    return strip(a) === strip(b);
  };
  const isDirty = () => !sameContent(data, published);

  const findSection = (d, id) => d.sections.find((s) => s.id === id);
  function findMember(d, id) {
    for (const section of d.sections) {
      const index = section.members.findIndex((m) => m.id === id);
      if (index >= 0) return { section, index, member: section.members[index] };
    }
    return null;
  }

  function serialize(d) {
    return '/* MAP Dar es Salaam Node - team chart data.\n' +
      ' * The editor (open the site with ?edit) rewrites this file when you publish.\n' +
      ' * You can also edit it by hand: everything after "window.TEAM_DATA =" is plain JSON. */\n' +
      'window.TEAM_DATA = ' + JSON.stringify(d, null, 2) + ';\n';
  }

  function parseDataText(text) {
    const at = text.indexOf('TEAM_DATA');
    const start = text.indexOf('{', at < 0 ? 0 : at);
    const end = text.lastIndexOf('}');
    if (start < 0 || end < start) throw new Error('No data found in that file.');
    let raw;
    try { raw = JSON.parse(text.slice(start, end + 1)); } catch (e) {
      throw new Error('That file could not be read as team data (' + e.message + ').');
    }
    return normalize(raw);
  }

  // ---------------------------------------------------------------------------
  // Changes, undo / redo, draft autosave
  // ---------------------------------------------------------------------------
  /**
   * Apply a change. `mutate` edits the data it is given, or returns new data.
   * Pass {render:false} when the screen already shows the change (inline text).
   */
  function commit(mutate, opts = {}) {
    const before = JSON.stringify(data);
    const next = clone(data);
    const result = mutate(next);
    const after = result || next;
    if (JSON.stringify(after) === before) return false;
    undoStack.push(before);
    if (undoStack.length > 100) undoStack.shift();
    redoStack = [];
    data = after;
    hideToast();
    afterChange(opts.render !== false);
    return true;
  }

  function undo() {
    if (!undoStack.length) return;
    redoStack.push(JSON.stringify(data));
    data = JSON.parse(undoStack.pop());
    afterChange(true);
  }
  function redo() {
    if (!redoStack.length) return;
    undoStack.push(JSON.stringify(data));
    data = JSON.parse(redoStack.pop());
    afterChange(true);
  }

  function afterChange(doRender) {
    saveDraft();
    if (doRender) render(); else updateToolbar();
  }

  let warnedStorage = false;
  function saveDraft() {
    if (!canEdit) return;
    if (!isDirty()) { removeLS(LS.draft); return; }
    const ok = writeLS(LS.draft, { data, basedOn: published.updatedAt, savedAt: new Date().toISOString() });
    if (!ok && !warnedStorage) {
      warnedStorage = true;
      toast('This browser could not save your draft (storage is full). Use More ▸ Download data file to keep your changes.', { error: true, duration: 12000 });
    }
  }

  // ---------------------------------------------------------------------------
  // Rendering
  // ---------------------------------------------------------------------------
  function render() {
    document.body.classList.toggle('editing', editing);

    bindHeaderField($('#title'), 'title', false);
    bindHeaderField($('#location'), 'location', true);
    bindHeaderField($('#footer'), 'footer', true);
    $('#updated').textContent = data.updatedAt ? 'Updated ' + fmtDate(data.updatedAt) : '';

    const org = $('#org');
    org.replaceChildren();
    if (loadError && !data.sections.some((s) => s.members.length)) {
      org.append(el('div', { class: 'load-error' }, loadError));
    }
    const lead = data.sections.find((s) => s.leadership);
    const others = data.sections.filter((s) => !s.leadership);
    org.classList.toggle('no-lead', !lead);
    if (lead) org.append(renderLeadership(lead));

    const col = el('div', { class: 'teams-col' });
    others.forEach((sec, i) => col.append(renderSection(sec, i, others.length)));
    if (editing) {
      col.append(el('button', { type: 'button', class: 'add-section', onclick: addSection }, '+ Add section'));
    }
    org.append(col);

    updateToolbar();
    clearTimeout(fitTimer);
    fitTimer = setTimeout(() => fitPrint(), 120);
  }
  let fitTimer = null;

  function bindHeaderField(node, key, allowEmpty) {
    if (document.activeElement !== node) node.textContent = data.settings[key] || '';
    if (!node.dataset.bound) {
      node.dataset.bound = '1';
      makeEditable(node, () => data.settings[key] || '', (d, v) => { d.settings[key] = v; }, allowEmpty);
    }
    if (editing) node.contentEditable = 'plaintext-only';
    else node.removeAttribute('contenteditable');
  }

  /** Inline text editing for titles. Enter saves, Escape cancels. */
  function makeEditable(node, get, set, allowEmpty) {
    node.spellcheck = false;
    node.addEventListener('keydown', (e) => {
      if (!editing) return;
      if (e.key === 'Enter') { e.preventDefault(); node.blur(); }
      if (e.key === 'Escape') { node.textContent = get(); node.blur(); }
    });
    node.addEventListener('blur', () => {
      if (!editing) return;
      const v = node.textContent.replace(/\s+/g, ' ').trim();
      if (!v && !allowEmpty) { node.textContent = get(); return; }
      node.textContent = v;
      if (v !== get()) commit((d) => set(d, v), { render: false });
    });
  }

  function renderLeadership(sec) {
    const title = el('div', { class: 'smt-title', 'data-placeholder': 'Section title' }, sec.title);
    if (editing) editableTitle(title, sec.id);
    return el('div', { class: 'smt-col', 'data-section': sec.id }, title, renderMembers(sec));
  }

  function renderSection(sec, idx, count) {
    const title = el('div', { class: 'team-title', 'data-placeholder': 'Section title' }, sec.title);
    const head = el('div', { class: 'section-head' }, title);
    if (editing) {
      editableTitle(title, sec.id);
      head.append(el('div', { class: 'section-tools' },
        iconBtn('↑', 'Move section up', () => moveSection(sec.id, -1), '', idx === 0),
        iconBtn('↓', 'Move section down', () => moveSection(sec.id, +1), '', idx === count - 1),
        iconBtn('✕', 'Delete section', () => deleteSection(sec.id), 'danger'),
      ));
    }
    return el('section', { class: 'team', 'data-section': sec.id }, head, renderMembers(sec));
  }

  function editableTitle(node, sectionId) {
    node.contentEditable = 'plaintext-only';
    node.title = 'Click to rename';
    makeEditable(node,
      () => (findSection(data, sectionId) || {}).title || '',
      (d, v) => { const s = findSection(d, sectionId); if (s) s.title = v; },
      false);
  }

  function renderMembers(sec) {
    const box = el('div', { class: 'members' + (sec.leadership ? ' smt-members' : ''), 'data-section': sec.id });
    const offset = sec.leadership ? 1 : 0; // keeps the original poster's colours
    sec.members.forEach((m, i) => box.append(renderMember(m, sec, (i + offset) % 5)));
    if (editing) {
      box.append(el('button', {
        type: 'button', class: 'add-card', title: 'Add a person to ' + sec.title,
        onclick: () => openMemberDialog(sec.id, null),
      }, el('div', { class: 'avatar' }, '+'), el('div', { class: 'name' }, 'Add person')));
      bindDropZone(box, sec.id);
    }
    return box;
  }

  function renderMember(m, sec, tint) {
    const avatar = el('div', { class: 'avatar' });
    if (m.photo) {
      const img = el('img', { src: m.photo, alt: '' });
      img.addEventListener('error', () => { avatar.textContent = initialsOf(m); });
      avatar.append(img);
    } else {
      avatar.textContent = initialsOf(m);
    }
    const card = el('div', { class: 'member tint-' + tint, 'data-id': m.id },
      avatar,
      el('div', { class: 'name' }, m.name || '—'),
      m.role ? el('div', { class: 'role' }, m.role) : null);

    if (editing) {
      card.draggable = true;
      card.tabIndex = 0;
      card.title = 'Click to edit · drag to move';
      card.append(el('div', { class: 'card-actions' },
        iconBtn('✎', 'Edit ' + (m.name || 'person'), () => openMemberDialog(sec.id, m.id)),
        iconBtn('✕', 'Remove ' + (m.name || 'person'), () => removeMember(m.id), 'danger')));
      card.addEventListener('click', (e) => {
        if (!e.target.closest('.card-actions')) openMemberDialog(sec.id, m.id);
      });
      card.addEventListener('keydown', (e) => {
        if (e.target !== card) return;
        if (e.key === 'Enter') { e.preventDefault(); openMemberDialog(sec.id, m.id); }
        if (e.key === 'Delete') { e.preventDefault(); removeMember(m.id); }
      });
      card.addEventListener('dragstart', (e) => {
        dragId = m.id;
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', m.name || m.id);
        requestAnimationFrame(() => card.classList.add('dragging'));
      });
      card.addEventListener('dragend', () => {
        dragId = null;
        card.classList.remove('dragging');
        marker.remove();
      });
    }
    return card;
  }

  function iconBtn(label, title, onClick, cls, disabled) {
    return el('button', {
      type: 'button', class: 'icon-btn ' + (cls || ''), title, 'aria-label': title, disabled: !!disabled,
      onclick: (e) => { e.stopPropagation(); onClick(); },
    }, label);
  }

  // ---------------------------------------------------------------------------
  // Drag & drop of people (within and between sections)
  // ---------------------------------------------------------------------------
  let dragId = null;
  const marker = el('div', { class: 'drop-marker' });

  function bindDropZone(box, sectionId) {
    // `box` is attached to its section right after this call, so wire up the
    // whole section (not just the row of people) as the drop area afterwards.
    queueMicrotask(() => {
      const z = box.closest('.team, .smt-col') || box;
      z.addEventListener('dragover', (e) => {
        if (!dragId) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        placeMarker(box, e.clientX, e.clientY);
      });
      z.addEventListener('dragleave', (e) => {
        if (!z.contains(e.relatedTarget)) marker.remove();
      });
      z.addEventListener('drop', (e) => {
        if (!dragId) return;
        e.preventDefault();
        const index = marker.parentNode === box
          ? [...box.children].filter((c) => c.classList.contains('member') && !c.classList.contains('dragging'))
            .indexOf(marker.nextElementSibling) : -1;
        const id = dragId;
        marker.remove();
        moveMember(id, sectionId, index);
      });
    });
  }

  function placeMarker(box, x, y) {
    const cards = [...box.children].filter((c) => c.classList.contains('member') && !c.classList.contains('dragging'));
    let before = null;
    for (const c of cards) {
      const r = c.getBoundingClientRect();
      if (y < r.top || (y <= r.bottom && x < r.left + r.width / 2)) { before = c; break; }
    }
    if (!before) before = box.querySelector(':scope > .add-card');
    if (marker.parentNode !== box || marker.nextElementSibling !== before) box.insertBefore(marker, before);
  }

  /** index = position among the other people in the target section; -1 = end. */
  function moveMember(id, toSectionId, index) {
    commit((d) => {
      const f = findMember(d, id);
      const target = findSection(d, toSectionId);
      if (!f || !target) return;
      const [m] = f.section.members.splice(f.index, 1);
      if (index < 0 || index > target.members.length) target.members.push(m);
      else target.members.splice(index, 0, m);
    });
  }

  // ---------------------------------------------------------------------------
  // People & sections actions
  // ---------------------------------------------------------------------------
  function removeMember(id) {
    const f = findMember(data, id);
    if (!f) return;
    commit((d) => { const g = findMember(d, id); g.section.members.splice(g.index, 1); });
    toast(`Removed ${f.member.name || 'person'} from ${f.section.title}.`, { action: 'Undo', onAction: undo });
  }

  function moveSection(id, dir) {
    commit((d) => {
      const idxs = d.sections.map((s, i) => (s.leadership ? -1 : i)).filter((i) => i >= 0);
      const pos = idxs.findIndex((i) => d.sections[i].id === id);
      const other = idxs[pos + dir];
      if (pos < 0 || other == null) return;
      const a = idxs[pos];
      [d.sections[a], d.sections[other]] = [d.sections[other], d.sections[a]];
    });
  }

  function addSection() {
    const id = uid('s');
    commit((d) => { d.sections.push({ id, title: 'New section', members: [] }); });
    const t = document.querySelector(`.team[data-section="${id}"] .team-title`);
    if (t) {
      t.scrollIntoView({ block: 'center', behavior: 'smooth' });
      t.focus();
      const range = document.createRange();
      range.selectNodeContents(t);
      const sel = getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
    }
  }

  async function deleteSection(id) {
    const sec = findSection(data, id);
    if (!sec) return;
    const n = sec.members.length;
    if (!n) {
      commit((d) => { d.sections = d.sections.filter((s) => s.id !== id); });
      toast(`Deleted section “${sec.title}”.`, { action: 'Undo', onAction: undo });
      return;
    }
    const targets = data.sections.filter((s) => s.id !== id);
    const select = el('select', { id: 'moveTarget' },
      targets.map((s) => el('option', { value: s.id }, 'Move them to “' + s.title + '”')),
      el('option', { value: '' }, `Delete ${n === 1 ? 'this person' : 'all ' + n + ' people'} too`));
    const ok = await ask(`Delete “${sec.title}”?`,
      `This section has ${n} ${n === 1 ? 'person' : 'people'} in it. What should happen to them?`,
      [{ label: 'Cancel', value: false }, { label: 'Delete section', value: true, cls: 'danger' }],
      el('div', { class: 'field' }, select));
    if (!ok) return;
    const to = select.value;
    commit((d) => {
      const s = findSection(d, id);
      if (to) findSection(d, to).members.push(...s.members);
      d.sections = d.sections.filter((x) => x.id !== id);
    });
    toast(`Deleted section “${sec.title}”.`, { action: 'Undo', onAction: undo });
  }

  // ---------------------------------------------------------------------------
  // Person dialog
  // ---------------------------------------------------------------------------
  const memberDlg = $('#memberDlg');
  const f = {
    form: $('#memberForm'), title: $('#memberDlgTitle'), name: $('#fName'), role: $('#fRole'),
    section: $('#fSection'), initials: $('#fInitials'), photoUrl: $('#fPhotoUrl'),
    preview: $('#photoPreview'), input: $('#photoInput'),
    del: $('#memberDeleteBtn'), again: $('#memberAgainBtn'),
  };
  let memberCtx = { sectionId: null, memberId: null, photo: '' };

  function openMemberDialog(sectionId, memberId) {
    const m = memberId ? findMember(data, memberId).member : null;
    memberCtx = { sectionId, memberId, photo: m?.photo || '' };
    f.title.textContent = m ? 'Edit person' : 'Add person';
    f.name.value = m?.name || '';
    f.role.value = m?.role || '';
    f.initials.value = m?.initials || '';
    f.photoUrl.value = m?.photo && !m.photo.startsWith('data:') ? m.photo : '';
    f.section.replaceChildren(...data.sections.map((s) => el('option', { value: s.id }, s.title)));
    f.section.value = sectionId;
    f.del.hidden = !m;
    f.again.hidden = !!m;
    updatePreview();
    if (!memberDlg.open) memberDlg.showModal();
    f.name.focus();
  }

  function updatePreview() {
    const m = { name: f.name.value, initials: f.initials.value.trim() };
    f.preview.replaceChildren();
    if (memberCtx.photo) {
      const img = el('img', { src: memberCtx.photo, alt: '' });
      img.addEventListener('error', () => { f.preview.textContent = initialsOf(m); });
      f.preview.append(img);
    } else {
      f.preview.textContent = initialsOf(m);
    }
    $('#photoRemoveBtn').hidden = !memberCtx.photo;
  }

  function saveMember(keepOpen) {
    const name = f.name.value.replace(/\s+/g, ' ').trim();
    if (!name) {
      f.name.focus();
      f.name.setCustomValidity('Please enter a name.');
      f.name.reportValidity();
      return;
    }
    const role = f.role.value.trim();
    const initials = f.initials.value.trim().toUpperCase();
    const photo = memberCtx.photo;
    const targetId = f.section.value;
    const { memberId } = memberCtx;
    const setOpt = (o, k, v) => { if (v) o[k] = v; else delete o[k]; };

    commit((d) => {
      const target = findSection(d, targetId);
      let m;
      if (memberId) {
        const found = findMember(d, memberId);
        m = found.member;
        if (found.section.id !== targetId) {
          found.section.members.splice(found.index, 1);
          target.members.push(m);
        }
      } else {
        m = { id: uid('m') };
        target.members.push(m);
      }
      m.name = name;
      setOpt(m, 'role', role);
      setOpt(m, 'initials', initials);
      setOpt(m, 'photo', photo);
    });

    if (keepOpen) {
      toast(`Added ${name}.`);
      openMemberDialog(targetId, null);
    } else {
      memberDlg.close();
    }
  }

  f.form.addEventListener('submit', (e) => { e.preventDefault(); saveMember(false); });
  f.again.addEventListener('click', () => saveMember(true));
  $('#memberCancelBtn').addEventListener('click', () => memberDlg.close());
  f.del.addEventListener('click', () => { memberDlg.close(); removeMember(memberCtx.memberId); });
  f.name.addEventListener('input', () => { f.name.setCustomValidity(''); updatePreview(); });
  f.initials.addEventListener('input', updatePreview);
  f.photoUrl.addEventListener('change', () => { memberCtx.photo = f.photoUrl.value.trim(); updatePreview(); });
  $('#photoUploadBtn').addEventListener('click', () => f.input.click());
  $('#photoRemoveBtn').addEventListener('click', () => { memberCtx.photo = ''; f.photoUrl.value = ''; updatePreview(); });
  f.input.addEventListener('change', async () => {
    const file = f.input.files[0];
    f.input.value = '';
    if (!file) return;
    try {
      memberCtx.photo = await processPhoto(file);
      f.photoUrl.value = '';
      updatePreview();
    } catch (err) {
      toast(err.message, { error: true });
    }
  });

  /** Square-crop (slightly above centre, where faces usually are) and shrink a photo. */
  function processPhoto(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        const w = img.naturalWidth, h = img.naturalHeight;
        const side = Math.min(w, h);
        const sx = (w - side) / 2;
        const sy = h > w ? (h - side) * 0.3 : 0;
        const out = Math.min(PHOTO_SIZE, side);
        const canvas = el('canvas', { width: out, height: out });
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, out, out);
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, sx, sy, side, side, 0, 0, out, out);
        resolve(canvas.toDataURL('image/jpeg', 0.85));
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error('That image could not be opened. Try a JPG or PNG file.'));
      };
      img.src = url;
    });
  }

  // ---------------------------------------------------------------------------
  // Generic "ask" dialog
  // ---------------------------------------------------------------------------
  function ask(title, message, buttons, extra) {
    const dlg = $('#askDlg');
    $('#askTitle').textContent = title;
    $('#askMsg').textContent = message;
    $('#askExtra').replaceChildren(...(extra ? [extra] : []));
    return new Promise((resolve) => {
      let done = false;
      const finish = (v) => {
        if (done) return;
        done = true;
        dlg.removeEventListener('close', onClose);
        if (dlg.open) dlg.close();
        resolve(v);
      };
      const onClose = () => finish(false);
      dlg.addEventListener('close', onClose);
      $('#askActions').replaceChildren(...buttons.map((b) =>
        el('button', { type: 'button', class: 'btn ' + (b.cls || ''), onclick: () => finish(b.value) }, b.label)));
      dlg.showModal();
      const first = $('#askActions').firstElementChild; // the safe choice
      if (first) first.focus();
    });
  }

  // ---------------------------------------------------------------------------
  // Toast
  // ---------------------------------------------------------------------------
  let toastTimer = null;
  function toast(msg, { action, onAction, href, error, duration = 7000 } = {}) {
    const t = $('#toast');
    t.replaceChildren(el('span', {}, msg));
    t.classList.toggle('error', !!error);
    if (action) {
      t.append(href
        ? el('a', { href, target: '_blank', rel: 'noopener' }, action)
        : el('button', { type: 'button', onclick: () => { hideToast(); onAction(); } }, action));
    }
    t.append(el('button', { type: 'button', class: 'x', 'aria-label': 'Close', onclick: hideToast }, '×'));
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(hideToast, duration);
  }
  function hideToast() {
    clearTimeout(toastTimer);
    $('#toast').hidden = true;
  }

  // ---------------------------------------------------------------------------
  // Print / PDF
  // ---------------------------------------------------------------------------
  const printDlg = $('#printDlg');
  const printOpts = () => ({ paper: 'A4', orientation: 'landscape', fit: true, ...(readLS(LS.print) || {}) });

  /**
   * Choose the page orientation and poster width that give the largest text
   * while the whole chart still fits on one page, then set the @page size and
   * the zoom used when printing. Returns what was chosen.
   */
  function fitPrint(opts = printOpts()) {
    const [a, b] = PAPER[opts.paper] || PAPER.A4;
    const margin = 8;          // mm
    const px = 96 / 25.4;      // CSS px per mm
    const root = document.documentElement.style;
    const poster = $('#poster');
    const orientations = opts.orientation === 'portrait' ? ['portrait']
      : opts.orientation === 'landscape' || !opts.fit ? ['landscape'] : ['landscape', 'portrait'];
    const widths = opts.fit ? [800, 900, 1000, 1100, 1200, 1300, 1400, 1500, 1600] : null;

    let best = null;
    document.body.classList.add('measure-print');
    for (const o of orientations) {
      const land = o === 'landscape';
      const pageW = ((land ? b : a) - 2 * margin) * px;
      const pageH = ((land ? a : b) - 2 * margin) * px;
      for (const w of widths || [land ? 1400 : 1000]) {
        root.setProperty('--print-width', w + 'px');
        const h = poster.getBoundingClientRect().height;
        const zoom = opts.fit && h > 0 ? Math.min(pageW / w, pageH / h) : pageW / w;
        const fill = (w * zoom) / pageW; // how much of the page width is used
        // A row of people spilling onto a second line looks untidy: only accept
        // that if it gives clearly bigger text (>15%).
        const wraps = rowsWrap(poster);
        const score = zoom * (wraps ? 0.85 : 1);
        // Best score wins; for (nearly) equal scores, prefer no wrapping, then fill more of the page.
        const tie = best && Math.abs(score - best.score) <= 0.01;
        if (!best || (!tie && score > best.score) ||
            (tie && (best.wraps && !wraps || best.wraps === wraps && fill > best.fill + 0.01))) {
          best = { orientation: o, width: w, zoom, fill, score, wraps };
        }
      }
    }
    document.body.classList.remove('measure-print');

    root.setProperty('--print-width', best.width + 'px');
    root.setProperty('--print-zoom', String(Math.floor(best.zoom * 0.98 * 1000) / 1000));
    $('#page-style').textContent = `@page { size: ${opts.paper} ${best.orientation}; margin: ${margin}mm; }`;
    return best;
  }

  function rowsWrap(poster) {
    return [...poster.querySelectorAll('.teams-col .members')].some((box) => {
      const cards = box.querySelectorAll(':scope > .member');
      return cards.length > 1 && cards[cards.length - 1].offsetTop > cards[0].offsetTop + 5;
    });
  }

  let printing = false;
  let wasEditing = false;
  function preparePrint() {
    if (printing) return;
    printing = true;
    wasEditing = editing;
    if (editing) { editing = false; render(); }
    fitPrint();
  }
  function finishPrint() {
    if (!printing) return;
    printing = false;
    if (wasEditing) { editing = true; render(); }
  }
  window.addEventListener('beforeprint', preparePrint);
  window.addEventListener('afterprint', finishPrint);

  const readPrintForm = () => ({ paper: $('#pPaper').value, orientation: $('#pOrient').value, fit: $('#pFit').checked });

  /** Show what the current choices will produce, measured on the clean (non-editing) chart. */
  function previewPrint() {
    const opts = readPrintForm();
    const restore = editing;
    if (restore) { editing = false; render(); }
    const best = fitPrint(opts);
    if (restore) { editing = true; render(); }
    $('#printInfo').textContent = opts.fit
      ? `Prints on one ${opts.paper} ${best.orientation} page at ${Math.round(best.zoom * 100)}% size.`
      : `Prints ${opts.paper} ${best.orientation} at full page width; a long chart may use more than one page.`;
  }

  function openPrintDialog() {
    const o = printOpts();
    $('#pPaper').value = PAPER[o.paper] ? o.paper : 'A4';
    $('#pOrient').value = ['auto', 'landscape', 'portrait'].includes(o.orientation) ? o.orientation : 'auto';
    $('#pFit').checked = o.fit;
    previewPrint();
    printDlg.showModal();
  }
  ['#pPaper', '#pOrient', '#pFit'].forEach((s) => $(s).addEventListener('change', previewPrint));
  $('#printForm').addEventListener('submit', (e) => {
    e.preventDefault();
    writeLS(LS.print, readPrintForm());
    printDlg.close();
    preparePrint();
    setTimeout(() => window.print(), 60);
  });
  $('#printCancelBtn').addEventListener('click', () => printDlg.close());

  // ---------------------------------------------------------------------------
  // GitHub publishing
  // ---------------------------------------------------------------------------
  function defaultGh() {
    const d = { ...DEFAULT_GH };
    const host = location.hostname;
    if (host.endsWith('.github.io')) {
      d.owner = host.slice(0, -'.github.io'.length);
      const seg = location.pathname.split('/').filter(Boolean)[0];
      d.repo = seg && !seg.includes('.') ? decodeURIComponent(seg) : host;
    }
    return d;
  }
  const getGh = () => ({ ...defaultGh(), ...(readLS(LS.github) || {}) });

  const ghHeaders = (c, accept) => ({
    Accept: accept || 'application/vnd.github+json',
    Authorization: 'Bearer ' + c.token,
    'X-GitHub-Api-Version': '2022-11-28',
  });
  const repoUrl = (c) => `https://api.github.com/repos/${encodeURIComponent(c.owner)}/${encodeURIComponent(c.repo)}`;
  const fileUrl = (c) => `${repoUrl(c)}/contents/${c.path.split('/').filter(Boolean).map(encodeURIComponent).join('/')}`;

  async function ghError(res) {
    let detail = '';
    try { detail = (await res.json()).message || ''; } catch { /* ignore */ }
    const s = res.status;
    if (s === 401) return new Error('GitHub did not accept the token (it may be wrong or expired). Update it in More ▸ GitHub settings.');
    if (s === 403) return new Error('The token is not allowed to change this repository. It needs Contents: Read and write on it. ' + detail);
    if (s === 404) return new Error('Repository, branch or file not found, or the token has no access to it. Check More ▸ GitHub settings.');
    if (s === 409 || s === 422) return new Error('The file changed on GitHub while publishing. Please try again. ' + detail);
    return new Error(`GitHub error ${s}. ${detail}`);
  }

  function b64encode(text) {
    const bytes = new TextEncoder().encode(text);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }
  function b64decode(b64) {
    const bin = atob(b64.replace(/\s/g, ''));
    return new TextDecoder().decode(Uint8Array.from(bin, (ch) => ch.charCodeAt(0)));
  }

  /** Returns {sha, text} for the data file, or null if it does not exist yet. */
  async function ghGetFile(c) {
    const url = `${fileUrl(c)}?ref=${encodeURIComponent(c.branch)}`;
    const res = await fetch(url, { headers: ghHeaders(c), cache: 'no-store' });
    if (res.status === 404) {
      const repo = await fetch(repoUrl(c), { headers: ghHeaders(c), cache: 'no-store' });
      if (!repo.ok) throw await ghError(repo);
      return null; // repo is fine, the file just doesn't exist yet
    }
    if (!res.ok) throw await ghError(res);
    const j = await res.json();
    let text = '';
    if (j.content && j.encoding === 'base64') {
      text = b64decode(j.content);
    } else {
      const raw = await fetch(url, { headers: ghHeaders(c, 'application/vnd.github.raw+json'), cache: 'no-store' });
      if (raw.ok) text = await raw.text();
    }
    return { sha: j.sha, text };
  }

  async function ghPutFile(c, text, sha, message) {
    const body = { message, content: b64encode(text), branch: c.branch };
    if (sha) body.sha = sha;
    const res = await fetch(fileUrl(c), {
      method: 'PUT',
      headers: { ...ghHeaders(c), 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw await ghError(res);
    return res.json();
  }

  async function publish() {
    if (busy || !isDirty()) return;
    let c = getGh();
    if (!c.token) {
      if (!(await openGhDialog())) return;
      c = getGh();
      if (!c.token) return;
    }
    busy = true;
    updateToolbar();
    try {
      const remote = await ghGetFile(c);
      const m = remote && remote.text.match(/"updatedAt"\s*:\s*"([^"]*)"/);
      const remoteUpdated = m ? m[1] : null;
      if (remoteUpdated && newer(remoteUpdated, published.updatedAt)) {
        const go = await ask('The chart on GitHub has changed',
          `A newer version was published on ${fmtDate(remoteUpdated, true)}, after the version you started editing ` +
          '(from another computer, or edited by hand). Publishing will replace it with what you see now.',
          [{ label: 'Cancel', value: false }, { label: 'Replace it', value: true, cls: 'danger' }]);
        if (!go) return;
      }
      const out = clone(data);
      out.updatedAt = new Date().toISOString();
      const people = out.sections.reduce((n, s) => n + s.members.length, 0);
      const res = await ghPutFile(c, serialize(out), remote && remote.sha,
        `Update team chart (${people} people, ${out.sections.length} sections)`);
      published = out;
      data = clone(out);
      removeLS(LS.draft);
      writeLS(LS.published, { data: out });
      toast('Published. The live site updates within a minute or two.',
        res.commit && res.commit.html_url ? { action: 'View on GitHub', href: res.commit.html_url, duration: 10000 } : {});
    } catch (err) {
      toast(err.message || String(err), { error: true, duration: 15000 });
    } finally {
      busy = false;
      render();
    }
  }

  const ghDlg = $('#ghDlg');
  let ghResolve = null;
  function openGhDialog() {
    const c = getGh();
    $('#ghOwner').value = c.owner;
    $('#ghRepo').value = c.repo;
    $('#ghBranch').value = c.branch;
    $('#ghPath').value = c.path;
    $('#ghToken').value = c.token;
    setGhStatus('');
    ghDlg.returnValue = '';
    ghDlg.showModal();
    return new Promise((resolve) => { ghResolve = resolve; });
  }
  function readGhForm() {
    return {
      owner: $('#ghOwner').value.trim() || DEFAULT_GH.owner,
      repo: $('#ghRepo').value.trim() || DEFAULT_GH.repo,
      branch: $('#ghBranch').value.trim() || 'main',
      path: $('#ghPath').value.trim().replace(/^\/+/, '') || 'team-data.js',
      token: $('#ghToken').value.trim(),
    };
  }
  function setGhStatus(msg, kind) {
    const s = $('#ghStatus');
    s.textContent = msg;
    s.className = 'dlg-status' + (kind ? ' ' + kind : '');
  }
  ghDlg.addEventListener('close', () => { if (ghResolve) { ghResolve(ghDlg.returnValue === 'saved'); ghResolve = null; } });
  $('#ghForm').addEventListener('submit', (e) => {
    e.preventDefault();
    writeLS(LS.github, readGhForm());
    ghDlg.close('saved');
  });
  $('#ghCancelBtn').addEventListener('click', () => ghDlg.close('cancel'));
  $('#ghForgetBtn').addEventListener('click', () => {
    $('#ghToken').value = '';
    writeLS(LS.github, { ...readGhForm(), token: '' });
    setGhStatus('Token removed from this browser.', 'ok');
  });
  $('#ghTestBtn').addEventListener('click', async () => {
    const c = readGhForm();
    if (!c.token) { setGhStatus('Enter a token first.', 'err'); return; }
    setGhStatus('Checking…');
    try {
      const res = await fetch(repoUrl(c), { headers: ghHeaders(c), cache: 'no-store' });
      if (!res.ok) throw await ghError(res);
      const repo = await res.json();
      if (repo.permissions && !repo.permissions.push) {
        throw new Error('The token can read this repository but cannot write to it. Give it Contents: Read and write.');
      }
      const file = await ghGetFile(c);
      setGhStatus(`Connected to ${repo.full_name}. ` + (file ? `Found ${c.path} on ${c.branch}.` : `${c.path} will be created on ${c.branch}.`), 'ok');
    } catch (err) {
      setGhStatus(err.message, 'err');
    }
  });

  // ---------------------------------------------------------------------------
  // Toolbar
  // ---------------------------------------------------------------------------
  function updateToolbar() {
    if (!canEdit) return;
    const dirty = isDirty();
    $('#undoBtn').disabled = !undoStack.length;
    $('#redoBtn').disabled = !redoStack.length;
    $('#publishBtn').disabled = busy || !dirty;
    $('#publishBtn').textContent = busy ? 'Publishing…' : 'Publish to GitHub';
    $('#discardBtn').disabled = !dirty;
    $('#modeBtn').textContent = editing ? 'Preview' : 'Back to editing';
    const status = $('#status');
    status.textContent = dirty
      ? 'Unpublished changes, saved in this browser'
      : 'No unpublished changes' + (published.updatedAt ? ' · last published ' + fmtDate(published.updatedAt, true) : '');
    status.classList.toggle('dirty', dirty);
  }

  function setupEditor() {
    document.body.classList.add('has-toolbar');
    $('#toolbar').hidden = false;
    $('#publicLink').href = location.pathname;

    $('#undoBtn').addEventListener('click', undo);
    $('#redoBtn').addEventListener('click', redo);
    $('#modeBtn').addEventListener('click', () => { editing = !editing; render(); });
    $('#printBtn').addEventListener('click', openPrintDialog);
    $('#publishBtn').addEventListener('click', publish);

    const menu = $('#moreMenu');
    menu.addEventListener('click', (e) => { if (e.target.closest('.menu-list button')) menu.open = false; });
    document.addEventListener('click', (e) => { if (!menu.contains(e.target)) menu.open = false; });

    $('#ghSettingsBtn').addEventListener('click', openGhDialog);

    $('#exportBtn').addEventListener('click', () => {
      const out = clone(data);
      if (isDirty()) out.updatedAt = new Date().toISOString();
      const blob = new Blob([serialize(out)], { type: 'text/javascript' });
      const a = el('a', { href: URL.createObjectURL(blob), download: 'team-data.js' });
      document.body.append(a);
      a.click();
      setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
      toast('Downloaded team-data.js. Keep it as a backup, or upload it to the repository to publish by hand.');
    });

    $('#importBtn').addEventListener('click', () => $('#importInput').click());
    $('#importInput').addEventListener('change', async (e) => {
      const file = e.target.files[0];
      e.target.value = '';
      if (!file) return;
      try {
        const loaded = parseDataText(await file.text());
        loaded.updatedAt = data.updatedAt;
        if (!commit(() => loaded)) { toast('That file is the same as what is on screen.'); return; }
        toast(`Loaded ${file.name}. Check it, then publish.`, { action: 'Undo', onAction: undo });
      } catch (err) {
        toast(err.message, { error: true });
      }
    });

    $('#discardBtn').addEventListener('click', async () => {
      const ok = await ask('Discard unpublished changes?',
        'The chart will go back to the version that is currently published.',
        [{ label: 'Cancel', value: false }, { label: 'Discard changes', value: true, cls: 'danger' }]);
      if (!ok) return;
      commit(() => clone(published));
      toast('Changes discarded.', { action: 'Undo', onAction: undo });
    });

    document.addEventListener('keydown', (e) => {
      const t = e.target;
      if (t.closest && t.closest('input, textarea, select, [contenteditable="plaintext-only"], [contenteditable="true"], dialog')) return;
      const mod = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();
      if (mod && k === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
      else if (mod && (k === 'y' || (k === 'z' && e.shiftKey))) { e.preventDefault(); redo(); }
    });
  }

  // ---------------------------------------------------------------------------
  // Start-up
  // ---------------------------------------------------------------------------
  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.onload = resolve;
      s.onerror = () => { s.remove(); reject(new Error('Could not load ' + src)); };
      document.head.append(s);
    });
  }

  async function boot() {
    // Cache-busting so a freshly published file shows up on reload.
    try { await loadScript('team-data.js?v=' + Date.now()); } catch {
      try { await loadScript('team-data.js'); } catch { /* handled below */ }
    }

    let fromFile = null;
    try {
      if (window.TEAM_DATA) fromFile = normalize(window.TEAM_DATA);
    } catch (err) {
      loadError = 'team-data.js has a problem: ' + err.message;
    }
    if (!fromFile && !loadError) loadError = 'Could not load team-data.js. Make sure it is next to index.html.';

    // A copy this browser just published is used until GitHub Pages catches up.
    const local = readLS(LS.published);
    let localData = null;
    try { if (local && local.data) localData = normalize(local.data); } catch { /* ignore */ }
    if (localData && (!fromFile || newer(localData.updatedAt, fromFile.updatedAt))) {
      published = localData;
    } else {
      published = fromFile || emptyData();
      if (local) removeLS(LS.published);
    }
    if (published === localData || fromFile) loadError = '';
    data = clone(published);

    if (canEdit) {
      editing = true;
      setupEditor();
      const draft = readLS(LS.draft);
      let draftData = null;
      try { if (draft && draft.data) draftData = normalize(draft.data); } catch { /* ignore */ }
      if (draftData && !sameContent(draftData, published)) {
        data = draftData;
        if (newer(published.updatedAt, draft.basedOn)) {
          render();
          const keep = await ask('The published chart has changed',
            `You have unpublished changes from ${fmtDate(draft.savedAt, true)}, but a newer version of the chart was ` +
            `published on ${fmtDate(published.updatedAt, true)}. Which one do you want to continue with?`,
            [{ label: 'Load the published version', value: false }, { label: 'Keep my changes', value: true, cls: 'primary' }]);
          if (!keep) {
            undoStack.push(JSON.stringify(data));
            data = clone(published);
          }
          saveDraft();
        }
      } else if (draft) {
        removeLS(LS.draft);
      }
    } else {
      $('#printFab').hidden = false;
      $('#printFab').addEventListener('click', openPrintDialog);
    }

    render();
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => fitPrint());
  }

  boot();
})();
