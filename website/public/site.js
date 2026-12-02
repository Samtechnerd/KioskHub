// Screenshot tour tabs, copy buttons and a click-to-enlarge lightbox. No dependencies.
const tabs = [...document.querySelectorAll('.tabs [role=tab]')];
const tourImg = document.querySelector('.tour-shot img');
const tourCap = document.querySelector('.tour-shot figcaption');

function select(tab) {
  for (const t of tabs) t.setAttribute('aria-selected', String(t === tab));
  tourImg.style.opacity = '0.2';
  const next = new Image();
  next.src = `img/${tab.dataset.img}.webp`;
  next.onload = () => {
    tourImg.src = next.src;
    tourImg.alt = tab.dataset.caption;
    tourImg.style.opacity = '1';
  };
  tourCap.textContent = tab.dataset.caption;
}
tabs.forEach((tab, i) => {
  tab.addEventListener('click', () => select(tab));
  tab.addEventListener('keydown', (e) => {
    const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!d) return;
    const t = tabs[(i + d + tabs.length) % tabs.length];
    t.focus();
    select(t);
  });
});

for (const btn of document.querySelectorAll('.copy')) {
  btn.addEventListener('click', async () => {
    const text = document.getElementById(btn.dataset.copy)?.innerText ?? '';
    try {
      await navigator.clipboard.writeText(text);
      btn.textContent = 'Copied';
    } catch {
      btn.textContent = 'Select & copy';
    }
    setTimeout(() => (btn.textContent = 'Copy'), 1600);
  });
}

const box = document.querySelector('.lightbox');
const boxImg = box.querySelector('img');
document.addEventListener('click', (e) => {
  const img = e.target.closest('img[data-zoom]');
  if (!img) return;
  boxImg.src = img.currentSrc || img.src;
  boxImg.alt = img.alt;
  box.showModal();
});
box.addEventListener('click', () => box.close());
