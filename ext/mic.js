// Autorisation du micro pour l'extension (le document caché l'utilise ensuite sans fenêtre)
const msg = document.getElementById("msg");
async function ask() {
  try {
    const s = await navigator.mediaDevices.getUserMedia({ audio: true });
    s.getTracks().forEach((t) => t.stop());
    msg.className = "ok";
    msg.textContent = "C'est bon ! Retourne sur ta vidéo et clique de nouveau sur « Répéter ». Cette fenêtre va se fermer.";
    document.getElementById("go").hidden = true;
    setTimeout(() => window.close(), 2500);
  } catch (e) {
    msg.className = "bad";
    msg.textContent = e && e.name === "NotFoundError"
      ? "Aucun micro trouvé : branche un micro ou un casque, puis réessaie."
      : "Le micro est bloqué. Clique sur l'icône de cadenas ou de micro barré dans la barre d'adresse de cette fenêtre, autorise le micro, puis réessaie.";
  }
}
document.getElementById("go").onclick = ask;
ask();
