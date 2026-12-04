// ia — l'IA du studio des séries, réservée au propriétaire connecté.
//
//   etat                               → la clé Gemini est-elle posée ?
//   analyser  { serie_id }             → Gemini regarde les premières parties
//                                        (6 au plus, son compris) : résumé,
//                                        genre, titre de chaque partie, et une
//                                        description visuelle gardée pour les images
//   illustrer { serie_id, format }     → « banniere » (16:9, le héros de l'accueil)
//                                        ou « pochette » (9:16), dessinée d'après
//                                        les captures de la série
//
// Deux appels plutôt qu'un : chacun tient largement dans le temps accordé à
// une fonction, et le studio montre où il en est.

import { admin, erreur, json, lireCorps, preflight, proprietaire, texte } from "../_shared/base.ts";
import { analyser, attendreFichiers, dessiner, effacerFichiers, envoyerFichier, ErreurGemini, type FichierGemini } from "../_shared/gemini.ts";

// deno-lint-ignore no-explicit-any
type Ligne = any;

const MAX_PARTIES = 6;
const MAX_SECONDES = 6 * 60;
const MAX_REFERENCES = 4;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

Deno.serve(async (req) => {
  const p = preflight(req);
  if (p) return p;

  const moi = await proprietaire(req);
  if (!moi) return erreur("Connecte-toi d'abord.", 401);

  const corps = await lireCorps(req);
  try {
    if (corps.action === "etat") return json({ pret: Boolean(Deno.env.get("GEMINI_API_KEY")) });

    const id = texte(corps.serie_id, 40);
    if (!UUID.test(id)) return erreur("Série inconnue.", 404);
    const { data: serie } = await admin()
      .from("series")
      .select("id, slug, titre, synopsis, genre, pochette_url, banniere_url, captures, ia")
      .eq("id", id)
      .eq("formateur_id", moi.formateurId)
      .maybeSingle();
    if (!serie) return erreur("Série inconnue.", 404);

    switch (corps.action) {
      case "analyser":
        return json(await analyserSerie(serie));
      case "illustrer": {
        const format = corps.format === "pochette" ? "pochette" : "banniere";
        return json(await illustrer(serie, format));
      }
      default:
        return erreur("Action inconnue.");
    }
  } catch (e) {
    if (e instanceof ErreurGemini) return erreur(e.message, e.statut);
    console.error("ia :", e);
    return erreur(e instanceof Error ? e.message : "Erreur inattendue.", 500);
  }
});

// ---------------------------------------------------------------------------
// Regarder la série
// ---------------------------------------------------------------------------

const SCHEMA = {
  type: "OBJECT",
  properties: {
    synopsis: { type: "STRING", description: "Le résumé accrocheur de la série, en français, 2 ou 3 phrases, 350 caractères au plus, sans révéler la fin." },
    genre: { type: "STRING", description: "Un seul genre, un mot : Mystique, Drame, Horreur, Suspense, Trahison, Jalousie, Vengeance, Famille, Comédie, Fantastique, Romance, Action…" },
    titres: {
      type: "ARRAY",
      description: "Un titre court et intrigant pour chaque partie, dans l'ordre (50 caractères au plus, en français, sans « Partie N »).",
      items: { type: "STRING" },
    },
    visuel: {
      type: "STRING",
      description:
        "In English, 120 words max: the main characters' exact look (age, skin tone, hair, clothes), the setting, the colour palette, the lighting, the art style (3D animation, realistic AI video…) and the mood. Used to draw the series poster.",
    },
  },
  required: ["synopsis", "genre", "titres", "visuel"],
};

async function analyserSerie(serie: Ligne) {
  const { data: episodes } = await admin()
    .from("episodes")
    .select("id, numero, titre, video, duree")
    .eq("serie_id", serie.id)
    .order("numero");
  const importees = (episodes ?? []).filter((e: Ligne) => !String(e.video).startsWith("youtube:"));
  if (!importees.length) throw new ErreurGemini("Importe d'abord au moins une partie : l'IA regarde les vidéos importées (pas YouTube).", 400);

  // Les premières parties suffisent à comprendre l'histoire.
  const choisies: Ligne[] = [];
  let secondes = 0;
  for (const e of importees) {
    if (choisies.length >= MAX_PARTIES || (choisies.length && secondes + (e.duree ?? 60) > MAX_SECONDES)) break;
    choisies.push(e);
    secondes += e.duree ?? 60;
  }

  const envoyes: FichierGemini[] = [];
  try {
    for (const e of choisies) {
      const { data, error } = await admin().storage.from("episodes").download(e.video);
      if (error || !data) throw new Error(`La partie ${e.numero} est introuvable dans le stockage.`);
      const octets = new Uint8Array(await data.arrayBuffer());
      envoyes.push(await envoyerFichier(octets, data.type || "video/mp4", `${serie.slug}-${e.numero}`));
    }
    await attendreFichiers(envoyes);

    const consigne = [
      `Tu es le directeur éditorial d'Orci, une plateforme de mini-séries IA en français pour l'Afrique francophone.`,
      `Voici, dans l'ordre, les ${choisies.length} premières parties de la série « ${serie.titre} » (parties ${choisies.map((e: Ligne) => e.numero).join(", ")}).`,
      `Regarde-les et écoute les dialogues, puis rends en JSON :`,
      `- synopsis : le résumé qui donne envie de regarder, au présent, ton direct (comme une accroche TikTok), sans dévoiler la fin ;`,
      `- genre : le genre principal ;`,
      `- titres : exactement ${choisies.length} titres, un par partie, dans l'ordre ;`,
      `- visuel : la description visuelle demandée, en anglais.`,
    ].join("\n");
    const r = await analyser(envoyes, consigne, SCHEMA);

    const synopsis = String(r.synopsis ?? "").trim().slice(0, 600) || null;
    const genreBrut = String(r.genre ?? "").trim().replace(/\s+/g, " ").slice(0, 30);
    const genre = genreBrut.length >= 2 ? genreBrut[0].toLocaleUpperCase("fr") + genreBrut.slice(1) : null;
    const visuel = String(r.visuel ?? "").trim().slice(0, 1500);
    const titres = Array.isArray(r.titres) ? r.titres.map((t) => String(t ?? "").trim().replace(/^partie\s*\d+\s*[:\-–—]\s*/i, "").slice(0, 80)) : [];

    const maj: Ligne = { ia: { visuel, analyse_le: new Date().toISOString(), parties: choisies.map((e: Ligne) => e.numero) } };
    if (synopsis) maj.synopsis = synopsis;
    // Le genre choisi par le créateur reste le sien.
    if (genre && !serie.genre) maj.genre = genre;
    const { error } = await admin().from("series").update(maj).eq("id", serie.id);
    if (error) throw new Error(`Résumé non enregistré : ${error.message}`);

    // Un titre écrit par le créateur n'est jamais remplacé.
    const nommees: { numero: number; titre: string }[] = [];
    for (const [i, e] of choisies.entries()) {
      const t = titres[i];
      if (!t || e.titre) continue;
      await admin().from("episodes").update({ titre: t }).eq("id", e.id);
      nommees.push({ numero: e.numero, titre: t });
    }

    return { synopsis: maj.synopsis ?? serie.synopsis, genre: maj.genre ?? serie.genre, titres: nommees, parties_vues: choisies.length };
  } finally {
    await effacerFichiers(envoyes);
  }
}

// ---------------------------------------------------------------------------
// Dessiner la bannière ou la pochette
// ---------------------------------------------------------------------------

async function illustrer(serie: Ligne, format: "banniere" | "pochette") {
  const captures: string[] = Array.isArray(serie.captures) ? serie.captures.filter((u: unknown) => typeof u === "string") : [];
  const references: { octets: Uint8Array; type: string }[] = [];
  // Des images réparties sur l'épisode, pas seulement le début.
  const pas = Math.max(1, Math.floor(captures.length / MAX_REFERENCES));
  for (let i = 0; i < captures.length && references.length < MAX_REFERENCES; i += pas) {
    try {
      const r = await fetch(captures[i]);
      if (!r.ok) continue;
      references.push({ octets: new Uint8Array(await r.arrayBuffer()), type: r.headers.get("content-type") ?? "image/jpeg" });
    } catch {
      // une capture manquante : on fait avec les autres
    }
  }
  const visuel = String(serie.ia?.visuel ?? "");
  if (!references.length && !visuel && !serie.synopsis) {
    throw new ErreurGemini("Importe un épisode (ou lance l'analyse) avant de dessiner : l'IA a besoin d'images ou d'un résumé de la série.", 400);
  }

  const banniere = format === "banniere";
  const consigne = [
    banniere
      ? "Create a cinematic, wide 16:9 key art banner for the hero section of a streaming app, like a Netflix / Disney+ featured title."
      : "Create a vertical 9:16 movie poster for a mobile streaming app, like a Netflix title card.",
    `The series: "${serie.titre}"${serie.genre ? ` — genre: ${serie.genre}` : ""}.`,
    serie.synopsis ? `Story (in French): ${serie.synopsis}` : "",
    visuel ? `Visual description: ${visuel}` : "",
    references.length
      ? "The attached images are stills from the actual episodes. Keep the SAME characters (faces, skin tone, hair, clothes), the same setting and the same art style, so viewers instantly recognise the series. Recompose them into one striking, dramatic scene; do not make a collage."
      : "",
    banniere
      ? "Composition: the main character(s) on the right half, large and expressive, lit with dramatic rim light; the left 40% darker and calmer (deep shadows, soft bokeh) so a white title can be overlaid there. Edge-to-edge image, no border, no frame."
      : "Composition: the main character centred, upper two thirds; the bottom quarter darker and calm so a title can be overlaid. Edge-to-edge image, no border.",
    "Rich, saturated, high-contrast colours with a subtle purple and gold accent that fits a dark violet interface. Ultra detailed, sharp focus, professional poster quality.",
    "ABSOLUTELY NO text, letters, words, titles, captions, logos, watermarks or subtitles anywhere in the image.",
  ].filter(Boolean).join("\n");

  const image = await dessiner(consigne, references, banniere ? "16:9" : "9:16");
  const ext = image.type === "image/jpeg" ? "jpg" : image.type === "image/webp" ? "webp" : "png";
  const chemin = `series/${serie.id}/${format}-ia-${Date.now()}.${ext}`;
  const { error: envoi } = await admin().storage.from("medias").upload(chemin, image.octets, {
    contentType: image.type,
    cacheControl: "31536000",
    upsert: false,
  });
  if (envoi) throw new Error(`Image non enregistrée : ${envoi.message}`);
  const { data: pub } = admin().storage.from("medias").getPublicUrl(chemin);
  const url = pub.publicUrl;

  const colonne = banniere ? "banniere_url" : "pochette_url";
  const ancienne = serie[colonne] as string | null;
  // Une bannière de l'IA n'a jamais de texte : Orci écrit le titre par-dessus.
  const maj = banniere ? { banniere_url: url, banniere_titree: false } : { pochette_url: url };
  const { error } = await admin().from("series").update(maj).eq("id", serie.id);
  if (error) throw new Error(`Image non enregistrée : ${error.message}`);

  // L'ancienne image d'Orci part ; une image venue d'ailleurs reste où elle est.
  const prefixe = admin().storage.from("medias").getPublicUrl("").data.publicUrl;
  if (ancienne && ancienne.startsWith(prefixe)) {
    await admin().storage.from("medias").remove([ancienne.slice(prefixe.length)]);
  }
  return { url, format, references: references.length };
}
