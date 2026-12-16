(() => {
  const api = window.settingsApi, $ = id => document.getElementById(id);
  const favKey = f => (f.title || '') + '|' + (f.artist || '');

  function render(d) {
    $('ver').textContent = 'Phiên bản ' + d.version;
    document.querySelectorAll('#theme button').forEach(b => b.classList.toggle('on', b.dataset.v === d.theme));
    document.querySelectorAll('#mascotType button').forEach(b => b.classList.toggle('on', b.dataset.v === (d.mascotType || 'samurai')));
    $('scale').value = d.scale; $('scaleVal').textContent = Math.round(d.scale * 100) + '%';
    const ms = d.mascotScale || 1; $('mascotScale').value = ms; $('mascotScaleVal').textContent = Math.round(ms * 100) + '%';
    for (const k of ['mascot', 'lyrics', 'alwaysShow', 'autostart']) $(k).checked = !!d[k];
    const sel = $('display');
    sel.innerHTML = '';
    for (const x of d.displays) { const o = document.createElement('option'); o.value = x.id; o.textContent = x.label; sel.appendChild(o); }
    sel.value = String(d.display);
    if (sel.selectedIndex < 0) sel.value = 'primary';
    sel.disabled = d.displays.length < 2;

    const ul = $('favs'); ul.innerHTML = '';
    const favs = d.favorites || [];
    $('favCount').textContent = favs.length ? `(${favs.length})` : '';
    $('favEmpty').hidden = favs.length > 0;
    for (const f of favs) {
      const li = document.createElement('li'), t = document.createElement('div'), b = document.createElement('b'), s = document.createElement('span');
      t.className = 't'; b.textContent = f.title || '—'; s.textContent = f.artist || f.album || ''; t.append(b, s);
      const find = document.createElement('button'); find.textContent = 'Tìm'; find.title = 'Tìm trên YouTube';
      find.onclick = () => api.set('searchFav', favKey(f));
      const del = document.createElement('button'); del.textContent = 'Xóa';
      del.onclick = () => api.set('removeFav', favKey(f));
      li.append(t, find, del); ul.appendChild(li);
    }
  }

  document.querySelectorAll('#theme button').forEach(b => b.addEventListener('click', () => api.set('theme', b.dataset.v)));
  document.querySelectorAll('#mascotType button').forEach(b => b.addEventListener('click', () => api.set('mascotType', b.dataset.v)));
  $('scale').addEventListener('input', e => { $('scaleVal').textContent = Math.round(e.target.value * 100) + '%'; });
  $('scale').addEventListener('change', e => api.set('scale', +e.target.value));
  $('mascotScale').addEventListener('input', e => { $('mascotScaleVal').textContent = Math.round(e.target.value * 100) + '%'; api.set('mascotScale', +e.target.value); });
  $('mascotScale').addEventListener('change', e => api.set('mascotScale', +e.target.value));
  for (const k of ['mascot', 'lyrics', 'alwaysShow', 'autostart']) $(k).addEventListener('change', e => api.set(k, e.target.checked));
  $('display').addEventListener('change', e => api.set('display', e.target.value));
  $('resetPos').addEventListener('click', () => api.set('resetPos'));

  api.onData(render);
  api.get().then(render);
})();
