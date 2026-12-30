// Test préalable au « mode en direct » : le son du lecteur web Spotify arrive-t-il jusqu'à l'extension,
// ou la protection du lecteur ne laisse-t-elle que du silence ? On mesure seulement le volume : rien n'est enregistré.
(async () => {
  const $ = (id) => document.getElementById(id);
  if (!chrome.tabCapture) return;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!/^https:\/\/open\.spotify\.com\//.test(tab?.url || "")) return;
  $("spRow").style.display = "";
  const say = (t) => ($("spMsg").textContent = t);

  $("spTest").onclick = async () => {
    let stream, ac;
    $("spTest").disabled = true;
    try {
      const id = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id });
      stream = await navigator.mediaDevices.getUserMedia({ audio: { mandatory: { chromeMediaSource: "tab", chromeMediaSourceId: id } } });
      ac = new AudioContext();
      const src = ac.createMediaStreamSource(stream), meter = ac.createAnalyser();
      meter.fftSize = 2048;
      src.connect(meter);
      src.connect(ac.destination); // sinon l'onglet devient muet pendant le test
      await ac.resume();
      const buf = new Float32Array(meter.fftSize);
      let heard = 0, total = 0, played = false;
      for (let i = 0; i < 100; i++) {
        await new Promise((r) => setTimeout(r, 100));
        meter.getFloatTimeDomainData(buf);
        let sum = 0;
        for (const v of buf) sum += v * v;
        total++;
        if (Math.sqrt(sum / buf.length) > 0.003) heard++;
        played = played || !!(await chrome.tabs.get(tab.id)).audible;
        say(`Écoute… ${10 - Math.floor(i / 10)} s (laisse cette fenêtre ouverte)`);
      }
      const pc = Math.round((100 * heard) / total);
      if (pc >= 20) say(`✅ Kotoba entend Spotify (son reçu ${pc} % du temps). Le mode en direct est possible.`);
      else if (played) say(`❌ L'onglet joue du son mais Kotoba ne reçoit que du silence (${pc} %) : le lecteur est protégé.`);
      else say("Aucun son dans l'onglet : lance l'épisode sur Spotify (volume audible), puis relance le test.");
    } catch (e) {
      say("Test impossible : " + (e.message || e) + " (arrête la transcription automatique si elle tourne, puis réessaie).");
    } finally {
      stream?.getTracks().forEach((t) => t.stop());
      ac?.close();
      $("spTest").disabled = false;
    }
  };
})();
