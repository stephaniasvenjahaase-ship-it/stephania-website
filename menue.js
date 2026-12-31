// Schließt das Handy-Menü nach der Auswahl. Ohne JavaScript bleibt es bedienbar, nur offen.
const menue = document.getElementById('menue');
menue.addEventListener('click', (e) => {
  if (menue.hidePopover && e.target.closest('a') && menue.matches(':popover-open')) menue.hidePopover();
});
