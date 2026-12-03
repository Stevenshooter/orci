// Découper un épisode complet en parties d'environ 50 secondes, dans le
// navigateur du créateur, avant tout envoi.
//
// Rien n'est réencodé : chaque partie recopie les images et le son d'origine,
// entre deux images clés (les seuls endroits où une vidéo peut commencer
// proprement). La découpe prend donc quelques secondes, même pour un long
// épisode, et chaque partie reste sous la limite d'envoi de Supabase (50 Mo).
// Mediabunny ne se charge qu'ici, dans le studio.

const CIBLE = 50; // secondes par partie
const MIN_FIN = 15; // une dernière partie plus courte rejoint la précédente
const MIN_PARTIE = 25; // pas de coupe si l'image clé la plus proche fait une partie trop courte

/**
 * Les points de coupe (en secondes) : 0, puis une image clé vers 50 s, 100 s…
 * Exporté pour les essais.
 */
export function pointsDeCoupe(duree, imageCleAvant, imageCleApres) {
  return (async () => {
    const points = [0];
    for (let t = CIBLE; t < duree - MIN_FIN; t += CIBLE) {
      const prec = points[points.length - 1];
      let k = await imageCleAvant(t);
      // Images clés rares : la plus proche avant t ferait une partie trop courte.
      if (k == null || k - prec < MIN_PARTIE) k = await imageCleApres(t);
      if (k == null || k - prec < MIN_PARTIE || duree - k < MIN_FIN) continue;
      points.push(k);
      t = k; // la partie suivante se compte depuis la vraie coupe
    }
    points.push(duree);
    return points;
  })();
}

/**
 * Découpe `fichier` et rend les parties, l'une après l'autre :
 *   [{ fichier: File (MP4), debut, fin, duree }]
 * `progression(fraction, message)` suit l'avancement.
 */
export async function decouper(fichier, { progression = () => {} } = {}) {
  const mb = await import("mediabunny");
  const { Input, Output, Conversion, BlobSource, BufferTarget, Mp4OutputFormat, EncodedPacketSink, ALL_FORMATS } = mb;

  progression(0, "Lecture de la vidéo…");
  const input = new Input({ source: new BlobSource(fichier), formats: ALL_FORMATS });
  const video = await input.getPrimaryVideoTrack().catch(() => null);
  if (!video) throw new Error("Cette vidéo est illisible ici. Exporte-la en MP4 (H.264), puis réessaie.");
  const duree = await input.computeDuration();
  if (!Number.isFinite(duree) || duree < 1) throw new Error("La durée de cette vidéo est illisible. Exporte-la en MP4, puis réessaie.");

  const paquets = new EncodedPacketSink(video);
  const avant = async (t) => (await paquets.getKeyPacket(t))?.timestamp ?? null;
  const apres = async (t) => {
    const p = await paquets.getKeyPacket(t);
    const n = p ? await paquets.getNextKeyPacket(p) : await paquets.getFirstPacket();
    return n?.timestamp ?? null;
  };
  const points = await pointsDeCoupe(duree, avant, apres);
  const total = points.length - 1;
  const nom = fichier.name.replace(/\.[^.]+$/, "") || "episode";

  const parties = [];
  for (let i = 0; i < total; i++) {
    const debut = points[i];
    const fin = points[i + 1];
    const output = new Output({ format: new Mp4OutputFormat({ fastStart: "in-memory" }), target: new BufferTarget() });
    const conversion = await Conversion.init({
      input,
      output,
      // Le début tombe sur une image clé : la copie commence pile là.
      trim: { start: debut, end: fin },
      showWarnings: false,
    });
    if (!conversion.isValid) {
      throw new Error("Cette vidéo ne peut pas être découpée dans ce navigateur. Exporte-la en MP4 (H.264 + AAC), puis réessaie.");
    }
    conversion.onProgress = (p) => progression((i + p) / total, `Découpe de la partie ${i + 1} sur ${total}…`);
    await conversion.execute();
    const octets = output.target.buffer;
    parties.push({
      fichier: new File([octets], `${nom}-${String(i + 1).padStart(2, "0")}.mp4`, { type: "video/mp4" }),
      debut,
      fin,
      duree: Math.max(1, Math.round(fin - debut)),
    });
  }
  progression(1, `${total} partie${total > 1 ? "s" : ""} prête${total > 1 ? "s" : ""}.`);
  return { duree, parties };
}

/**
 * Quelques images tirées de la vidéo, réparties sur sa durée : l'IA s'en sert
 * pour dessiner la bannière avec les vrais personnages et le vrai décor.
 * Rend des JPEG de 768 px au plus sur le grand côté. Une image illisible est
 * sautée : la bannière peut se faire sans.
 */
export async function captures(fichier, duree, { nombre = 6, cote = 768 } = {}) {
  const url = URL.createObjectURL(fichier);
  const v = document.createElement("video");
  v.muted = true;
  v.playsInline = true;
  v.preload = "auto";
  v.src = url;
  const attendre = (evenement, ms = 10000) =>
    new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("délai")), ms);
      v.addEventListener(evenement, () => {
        clearTimeout(t);
        resolve();
      }, { once: true });
      v.addEventListener("error", () => {
        clearTimeout(t);
        reject(new Error("illisible"));
      }, { once: true });
    });

  const images = [];
  try {
    if (v.readyState < 1) await attendre("loadedmetadata");
    const d = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : duree;
    for (let i = 0; i < nombre; i++) {
      // Évite le tout début (générique, écran noir) et la toute fin.
      v.currentTime = d * (0.08 + (0.84 * i) / Math.max(1, nombre - 1));
      try {
        await attendre("seeked");
      } catch {
        continue;
      }
      const echelle = Math.min(1, cote / Math.max(v.videoWidth, v.videoHeight));
      const toile = document.createElement("canvas");
      toile.width = Math.max(1, Math.round(v.videoWidth * echelle));
      toile.height = Math.max(1, Math.round(v.videoHeight * echelle));
      toile.getContext("2d").drawImage(v, 0, 0, toile.width, toile.height);
      const blob = await new Promise((resolve) => toile.toBlob(resolve, "image/jpeg", 0.82));
      if (blob && blob.size > 2000) images.push(new File([blob], `capture-${i + 1}.jpg`, { type: "image/jpeg" }));
    }
  } catch {
    // Pas de captures : la bannière se fera d'après le résumé seul.
  } finally {
    v.removeAttribute("src");
    v.load();
    URL.revokeObjectURL(url);
  }
  return images;
}
