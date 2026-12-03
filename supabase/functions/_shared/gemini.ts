// Orci — Gemini (Google), l'IA qui regarde les vidéos et dessine les bannières.
//
// Gemini lit la vidéo ET le son (les dialogues portent l'histoire) et sait
// produire des images : une seule clé, GEMINI_API_KEY, dans les secrets des
// fonctions. Les noms de modèles changent souvent ; sans réglage, on prend le
// plus récent « flash » proposé par l'API. GEMINI_MODELE_TEXTE et
// GEMINI_MODELE_IMAGE imposent un modèle précis.

const API = "https://generativelanguage.googleapis.com";

export class ErreurGemini extends Error {
  constructor(message: string, readonly statut = 502) {
    super(message);
  }
}

function cle(): string {
  const k = Deno.env.get("GEMINI_API_KEY");
  if (!k) {
    throw new ErreurGemini(
      "L'IA n'est pas encore branchée : ajoute la clé GEMINI_API_KEY dans Supabase → Edge Functions → Secrets.",
      503,
    );
  }
  return k;
}

async function appel(chemin: string, init: RequestInit = {}): Promise<Response> {
  const h = new Headers(init.headers);
  h.set("x-goog-api-key", cle());
  const r = await fetch(chemin.startsWith("http") ? chemin : `${API}${chemin}`, { ...init, headers: h });
  if (r.ok) return r;
  let detail = "";
  try {
    detail = String((await r.json())?.error?.message ?? "");
  } catch {
    // corps illisible
  }
  if (r.status === 400 && /api key not valid|API_KEY_INVALID/i.test(detail)) {
    throw new ErreurGemini("La clé GEMINI_API_KEY est refusée par Google. Vérifie-la dans les secrets Supabase.", 503);
  }
  if (r.status === 429) throw new ErreurGemini("L'IA est saturée ou ton quota Gemini est épuisé. Réessaie dans quelques minutes.", 429);
  if (r.status === 403) throw new ErreurGemini(`Google refuse l'accès à ce modèle : ${detail || "vérifie la facturation de ta clé"}.`, 503);
  throw new ErreurGemini(`Gemini a répondu ${r.status}${detail ? ` : ${detail}` : ""}`, r.status >= 500 ? 502 : 400);
}

// ---------------------------------------------------------------------------
// Les modèles
// ---------------------------------------------------------------------------

let _modeles: string[] | null = null;

async function modeles(): Promise<string[]> {
  if (_modeles) return _modeles;
  const noms: string[] = [];
  let page = "";
  for (let i = 0; i < 5; i++) {
    const r = await appel(`/v1beta/models?pageSize=1000${page ? `&pageToken=${encodeURIComponent(page)}` : ""}`);
    const j = await r.json();
    for (const m of j.models ?? []) {
      if ((m.supportedGenerationMethods ?? []).includes("generateContent")) noms.push(String(m.name).replace(/^models\//, ""));
    }
    page = j.nextPageToken ?? "";
    if (!page) break;
  }
  _modeles = noms;
  return noms;
}

/** Le plus récent des modèles qui suivent `motif` (1er groupe = version), les versions stables d'abord. */
function plusRecent(noms: string[], motif: RegExp): string | null {
  const ok = noms
    .map((n) => ({ n, m: motif.exec(n) }))
    .filter((x) => x.m)
    .map((x) => ({ n: x.n, v: Number.parseFloat(x.m![1]), apercu: /preview|exp/.test(x.n) }))
    .sort((a, b) => Number(a.apercu) - Number(b.apercu) || b.v - a.v);
  return ok[0]?.n ?? null;
}

export async function modeleTexte(): Promise<string> {
  const impose = Deno.env.get("GEMINI_MODELE_TEXTE");
  if (impose) return impose;
  const noms = await modeles();
  const m = plusRecent(noms, /^gemini-(\d+(?:\.\d+)?)-flash(?:-preview(?:-[\w-]+)?)?$/);
  if (!m) throw new ErreurGemini("Aucun modèle Gemini « flash » n'est disponible avec cette clé.", 503);
  return m;
}

export async function modeleImage(): Promise<string> {
  const impose = Deno.env.get("GEMINI_MODELE_IMAGE");
  if (impose) return impose;
  const noms = await modeles();
  const m = plusRecent(noms, /^gemini-(\d+(?:\.\d+)?)-flash-image(?:-preview)?(?:-[\w-]+)?$/) ??
    plusRecent(noms, /^gemini-(\d+(?:\.\d+)?)-pro-image(?:-preview)?(?:-[\w-]+)?$/);
  if (!m) throw new ErreurGemini("Aucun modèle Gemini d'images n'est disponible avec cette clé (la génération d'images demande la facturation activée).", 503);
  return m;
}

// ---------------------------------------------------------------------------
// Les vidéos : envoyées dans l'espace de fichiers de Gemini (48 h), le temps
// d'être regardées, puis effacées.
// ---------------------------------------------------------------------------

export interface FichierGemini {
  readonly nom: string; // files/…
  readonly uri: string;
  readonly type: string;
}

export async function envoyerFichier(octets: Uint8Array, type: string, titre: string): Promise<FichierGemini> {
  const debut = await appel("/upload/v1beta/files", {
    method: "POST",
    headers: {
      "X-Goog-Upload-Protocol": "resumable",
      "X-Goog-Upload-Command": "start",
      "X-Goog-Upload-Header-Content-Length": String(octets.byteLength),
      "X-Goog-Upload-Header-Content-Type": type,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ file: { display_name: titre.slice(0, 120) } }),
  });
  const adresse = debut.headers.get("x-goog-upload-url");
  if (!adresse) throw new ErreurGemini("Gemini n'a pas ouvert l'envoi de la vidéo.");
  const fin = await appel(adresse, {
    method: "POST",
    headers: { "X-Goog-Upload-Offset": "0", "X-Goog-Upload-Command": "upload, finalize" },
    body: octets,
  });
  const f = (await fin.json()).file;
  return { nom: f.name, uri: f.uri, type: f.mimeType ?? type };
}

/** Attend que Gemini ait fini de lire les vidéos (quelques secondes par partie). */
export async function attendreFichiers(fichiers: FichierGemini[], delaiMs = 90_000): Promise<void> {
  const fin = Date.now() + delaiMs;
  const restants = new Set(fichiers.map((f) => f.nom));
  while (restants.size) {
    for (const nom of [...restants]) {
      const f = await (await appel(`/v1beta/${nom}`)).json();
      if (f.state === "ACTIVE") restants.delete(nom);
      else if (f.state === "FAILED") throw new ErreurGemini("Gemini n'a pas pu lire une des parties. Vérifie qu'elle se lit bien, puis réessaie.");
    }
    if (!restants.size) break;
    if (Date.now() > fin) throw new ErreurGemini("Gemini met trop de temps à lire les vidéos. Réessaie dans un instant.", 504);
    await new Promise((r) => setTimeout(r, 2500));
  }
}

export async function effacerFichiers(fichiers: FichierGemini[]): Promise<void> {
  await Promise.allSettled(fichiers.map((f) => appel(`/v1beta/${f.nom}`, { method: "DELETE" })));
}

// ---------------------------------------------------------------------------
// Les réponses
// ---------------------------------------------------------------------------

type Partie = Record<string, unknown>;

async function generer(modele: string, parts: Partie[], config: Record<string, unknown>): Promise<Partie[]> {
  const r = await appel(`/v1beta/models/${modele}:generateContent`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ contents: [{ role: "user", parts }], generationConfig: config }),
  });
  const j = await r.json();
  const c = j.candidates?.[0];
  if (!c?.content?.parts?.length) {
    const raison = j.promptFeedback?.blockReason ?? c?.finishReason ?? "";
    if (/SAFETY|PROHIBITED|BLOCK|IMAGE_SAFETY/i.test(String(raison))) {
      throw new ErreurGemini("L'IA a refusé ce contenu (filtre de sécurité de Google). Essaie avec d'autres images ou un autre résumé.", 422);
    }
    throw new ErreurGemini(`L'IA n'a rien rendu${raison ? ` (${raison})` : ""}. Réessaie.`);
  }
  return c.content.parts as Partie[];
}

/** Une réponse JSON qui suit `schema`, d'après des vidéos et une consigne. */
export async function analyser(videos: FichierGemini[], consigne: string, schema: Record<string, unknown>): Promise<Record<string, unknown>> {
  const modele = await modeleTexte();
  const parts: Partie[] = [
    ...videos.map((v) => ({ fileData: { mimeType: v.type, fileUri: v.uri } })),
    { text: consigne },
  ];
  const base = { responseMimeType: "application/json", responseSchema: schema, temperature: 0.7 };
  let rendu: Partie[];
  try {
    // Basse définition : l'histoire se comprend aussi bien, pour trois fois moins cher.
    rendu = await generer(modele, parts, { ...base, mediaResolution: "MEDIA_RESOLUTION_LOW" });
  } catch (e) {
    if (!(e instanceof ErreurGemini) || e.statut !== 400) throw e;
    rendu = await generer(modele, parts, base);
  }
  const texte = rendu.map((p) => (typeof p.text === "string" ? p.text : "")).join("");
  try {
    return JSON.parse(texte);
  } catch {
    throw new ErreurGemini("La réponse de l'IA est illisible. Réessaie.");
  }
}

/** Une image (octets + type) d'après une consigne et des images de référence. */
export async function dessiner(
  consigne: string,
  references: { octets: Uint8Array; type: string }[],
  format: "16:9" | "9:16",
): Promise<{ octets: Uint8Array; type: string }> {
  const modele = await modeleImage();
  const parts: Partie[] = [
    ...references.map((r) => ({ inlineData: { mimeType: r.type, data: base64(r.octets) } })),
    { text: consigne },
  ];
  let rendu: Partie[];
  try {
    rendu = await generer(modele, parts, { responseModalities: ["IMAGE"], imageConfig: { aspectRatio: format } });
  } catch (e) {
    // Un modèle qui ne connaît pas imageConfig : le format reste dans la consigne.
    if (!(e instanceof ErreurGemini) || e.statut !== 400) throw e;
    rendu = await generer(modele, parts, { responseModalities: ["TEXT", "IMAGE"] });
  }
  const image = rendu.find((p) => (p.inlineData as { data?: string } | undefined)?.data) as
    | { inlineData: { data: string; mimeType?: string } }
    | undefined;
  if (!image) throw new ErreurGemini("L'IA n'a pas rendu d'image. Réessaie.");
  return { octets: debase64(image.inlineData.data), type: image.inlineData.mimeType ?? "image/png" };
}

function base64(octets: Uint8Array): string {
  let s = "";
  for (let i = 0; i < octets.length; i += 0x8000) s += String.fromCharCode(...octets.subarray(i, i + 0x8000));
  return btoa(s);
}

function debase64(b64: string): Uint8Array {
  const s = atob(b64);
  const o = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) o[i] = s.charCodeAt(i);
  return o;
}
