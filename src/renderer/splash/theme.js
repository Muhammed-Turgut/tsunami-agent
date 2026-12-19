// Applies the app's theme before the first paint, so the splash never flashes the wrong color.
if (new URLSearchParams(location.search).get('theme') === 'light') document.documentElement.dataset.theme = 'light';
