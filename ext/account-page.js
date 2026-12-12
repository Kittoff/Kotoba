// Page ouverte par les liens des e-mails du compte Kotoba (confirmation d'adresse, mot de passe oublié)
const box = document.getElementById("box");
const head = '<h1><span>言葉</span> Kotoba</h1>';
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const send = (m) => chrome.runtime.sendMessage(m);
const show = (html) => { box.innerHTML = head + html; };
const p = new URLSearchParams(location.hash.slice(1) || location.search.slice(1));
history.replaceState(null, "", location.pathname); // les jetons ne restent pas dans l'historique
const counts = (r) => r && r.counts ? ` Tu as ${r.counts.cards} carte${r.counts.cards > 1 ? "s" : ""} dans ton compte.` : "";

(async () => {
  if (p.get("error") || p.get("error_code")) {
    const exp = /expired|otp_expired/i.test(p.get("error_code") + p.get("error_description"));
    show(`<p class="bad">${exp ? "Ce lien a expiré ou a déjà servi." : "Lien invalide : " + esc(p.get("error_description") || p.get("error"))}</p><p>Retourne dans Kotoba (Réglages → Compte et synchronisation) pour en demander un nouveau.</p>`);
    return;
  }
  const params = { access_token: p.get("access_token"), refresh_token: p.get("refresh_token"), expires_in: p.get("expires_in"), expires_at: p.get("expires_at") };
  if (!params.access_token || !params.refresh_token) {
    show(`<p>Ouvre Kotoba → Réglages → « Compte et synchronisation » pour te connecter ou créer un compte.</p>`);
    return;
  }
  const type = p.get("type") || "";
  if (type === "recovery") {
    show(`<p>Choisis un nouveau mot de passe (au moins 8 caractères).</p>
      <input type="password" id="p1" placeholder="Nouveau mot de passe" autocomplete="new-password">
      <input type="password" id="p2" placeholder="Encore une fois" autocomplete="new-password">
      <button id="go">Enregistrer</button><p id="msg"></p>`);
    document.getElementById("go").onclick = async () => {
      const a = document.getElementById("p1").value, b = document.getElementById("p2").value, msg = document.getElementById("msg");
      if (a !== b) { msg.className = "bad"; msg.textContent = "Les deux mots de passe sont différents."; return; }
      if (a.length < 8) { msg.className = "bad"; msg.textContent = "Au moins 8 caractères."; return; }
      document.getElementById("go").disabled = true;
      msg.className = ""; msg.textContent = "Enregistrement…";
      const r1 = await send({ type: "accountLink", params });
      if (r1 && r1.error && r1.code !== "network") { msg.className = "bad"; msg.textContent = r1.error; document.getElementById("go").disabled = false; return; }
      const r2 = await send({ type: "accountPassword", password: a });
      if (r2 && r2.error) { msg.className = "bad"; msg.textContent = r2.error; document.getElementById("go").disabled = false; return; }
      show(`<p class="ok">Mot de passe changé, tu es connecté.${counts(r1)}</p><p>Tu peux fermer cet onglet.</p>`);
    };
    return;
  }
  const r = await send({ type: "accountLink", params });
  if (r && r.error) { show(`<p class="bad">${esc(r.error)}</p><p>Essaie de te connecter dans Kotoba → Réglages → « Compte et synchronisation ».</p>`); return; }
  show(`<p class="ok">Adresse confirmée, Kotoba est connecté à ton compte.${counts(r)}</p><p>Tu peux fermer cet onglet et retourner à tes vidéos.</p>`);
})();
