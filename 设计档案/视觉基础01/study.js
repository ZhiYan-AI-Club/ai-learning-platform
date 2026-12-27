(() => {
  const body = document.body;
  const state = document.getElementById('state');
  const densityButtons = [...document.querySelectorAll('[data-density-set]')];
  const decorButtons = [...document.querySelectorAll('[data-decor-set]')];
  const names = {
    density: { airy: '舒展', compact: '紧凑' },
    decor: { on: '留光', off: '素面' },
  };

  const sync = (buttons, key) => {
    for (const button of buttons) {
      button.setAttribute('aria-pressed', String(button.dataset[key] === body.dataset[key.replace('Set', '')]));
    }
  };

  const announce = () => {
    if (!state) return;
    state.textContent = `疏密：${names.density[body.dataset.density]}。装饰：${names.decor[body.dataset.decor]}。`;
  };

  const setDensity = (value) => {
    body.dataset.density = value;
    sync(densityButtons, 'densitySet');
    announce();
  };

  const setDecor = (value) => {
    body.dataset.decor = value;
    sync(decorButtons, 'decorSet');
    announce();
  };

  densityButtons.forEach((button) =>
    button.addEventListener('click', () => setDensity(button.dataset.densitySet)));
  decorButtons.forEach((button) =>
    button.addEventListener('click', () => setDecor(button.dataset.decorSet)));

  // 也可直接打开某个状态：?density=compact&decor=off
  const query = new URLSearchParams(location.search);
  const density = query.get('density');
  const decor = query.get('decor');
  if (density === 'airy' || density === 'compact') setDensity(density);
  if (decor === 'on' || decor === 'off') setDecor(decor);

  announce();
})();
