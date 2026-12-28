const pill = document.getElementById('size-pill');
function update() {
  pill.textContent = `${window.innerWidth} × ${window.innerHeight}`;
}
window.addEventListener('resize', update);
update();
