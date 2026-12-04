// L'IA du studio des séries.
//
// ImportEpisode : le créateur choisit un épisode complet ; le navigateur le
// découpe en parties d'environ 50 secondes (compressées si elles sont lourdes),
// en tire quelques images, envoie chaque partie dès qu'elle est prête, puis l'IA regarde la série : résumé, genre,
// titres, et la bannière dessinée d'après les vraies images.
//
// PanneauIA : la bannière de la série, et de quoi la redessiner, refaire le
// résumé ou dessiner la pochette.

import { useState } from "react";
import { TOUT_GRATUIT } from "../config.js";
import { decouper, captures as tirerCaptures } from "../lib/decoupe.js";
import { imageAffiche, typeImage } from "../lib/image.js";
import { cheminStockage, fonction, inserer, modifier, supprimerFichier, televerser, televerserImage } from "../lib/supa.js";
import { Bouton, Icone, useDonnees } from "../ui.jsx";

const MAX_PARTIE = 50 * 1024 * 1024;

/** `n` essais, avec une pause qui s'allonge : un réseau mobile coupe souvent. */
async function essayer(n, faire) {
  for (let essai = 1; ; essai++) {
    try {
      return await faire(essai);
    } catch (e) {
      if (essai >= n || (e.statut && e.statut !== 0 && e.statut < 500 && e.statut !== 408 && e.statut !== 429)) throw e;
      await new Promise((r) => setTimeout(r, 2000 * essai));
    }
  }
}

function dureeCourte(s) {
  return s < 60 ? `${s} s` : `${Math.round(s / 60)} min`;
}

/** La clé Gemini est-elle posée ? (null pendant la vérification) */
function useIA() {
  const d = useDonnees(() => fonction("ia", { action: "etat" }, { admin: true }).catch(() => ({ pret: false })), []);
  return d.donnees ? d.donnees.pret : null;
}

/** Fait regarder la série à l'IA, puis dessine la bannière (et la pochette s'il n'y en a pas). */
async function passeIA(serie, { pochette, etape }) {
  etape("analyse", "en-cours");
  const analyse = await fonction("ia", { action: "analyser", serie_id: serie.id }, { admin: true });
  etape("analyse", "fait");
  etape("banniere", "en-cours");
  await fonction("ia", { action: "illustrer", serie_id: serie.id, format: "banniere" }, { admin: true });
  etape("banniere", "fait");
  if (pochette) {
    etape("pochette", "en-cours");
    await fonction("ia", { action: "illustrer", serie_id: serie.id, format: "pochette" }, { admin: true });
    etape("pochette", "fait");
  }
  return analyse;
}

const ETAPES = [
  ["decoupe", "Découpe en parties de 50 secondes (et compression)"],
  ["envoi", "Envoi des parties"],
  ["analyse", "L'IA regarde la série : résumé, genre, titres"],
  ["banniere", "L'IA dessine la bannière"],
  ["pochette", "L'IA dessine la pochette"],
];

export function ImportEpisode({ serie, prochaine, onChange, onIA }) {
  const pret = useIA();
  const [etat, setEtat] = useState(null); // { etapes: {cle: statut}, detail, progression, erreur, fini }
  const occupe = Boolean(etat && !etat.fini && !etat.erreur);
  const sansPochette = !serie.pochette_url;

  function etape(cle, statut) {
    setEtat((e) => ({ ...e, etapes: { ...e.etapes, [cle]: statut } }));
  }
  function detail(texte, progression = null) {
    setEtat((e) => ({ ...e, detail: texte, progression }));
  }

  async function choisir(ev) {
    const fichier = ev.target.files?.[0];
    ev.target.value = "";
    if (!fichier) return;
    if (!/^video\//.test(fichier.type) && !/\.(mp4|mov|m4v|webm)$/i.test(fichier.name)) {
      setEtat({ etapes: {}, erreur: "Choisis une vidéo (MP4 conseillé)." });
      return;
    }
    const etapes = Object.fromEntries(ETAPES.map(([c]) => [c, "attente"]));
    if (!pret) {
      etapes.analyse = etapes.banniere = "saute";
    }
    if (!pret || !sansPochette) etapes.pochette = "saute";
    setEtat({ etapes, detail: null, progression: null, erreur: null, fini: false });

    let enCours = "decoupe";
    try {
      // 1. Quelques images de l'épisode, pour que l'IA dessine les vrais
      //    personnages. Elles partent pendant la découpe.
      const capturesEnvoyees = (async () => {
        const images = await tirerCaptures(fichier, null).catch(() => []);
        const urls = [];
        const t = Date.now();
        for (const [i, img] of images.entries()) {
          try {
            urls.push(await televerserImage(`series/${serie.id}/captures/${t}-${i + 1}.jpg`, img));
          } catch {
            // une capture perdue n'empêche rien
          }
        }
        if (!urls.length) return;
        await modifier("series", `id=eq.${serie.id}`, { captures: urls });
        for (const u of serie.captures ?? []) {
          const c = cheminStockage(u, "medias");
          if (c) supprimerFichier("medias", c);
        }
      })().catch(() => {});

      // 2. La découpe (et la compression), dans ce navigateur. Chaque partie
      //    prête part aussitôt, pendant que la suivante se prépare.
      etape("decoupe", "en-cours");
      let prepa = "Lecture de la vidéo…";
      let envoi = null;
      let envoyees = 0;
      let total = null;
      const afficher = () => {
        const lignes = [envoi, prepa].filter(Boolean).join(" · ");
        const p = total ? (envoyees + (envoi ? envoiFraction : 0)) / total : null;
        detail(lignes, p);
      };
      let envoiFraction = 0;
      const file = [];
      let reveil = null;
      let decoupeFinie = false;
      const attendrePartie = () =>
        file.length || decoupeFinie ? Promise.resolve() : new Promise((r) => (reveil = r));

      const envoiParties = (async () => {
        for (let i = 0; ; i++) {
          await attendrePartie();
          const p = file.shift();
          if (!p) return;
          if (p.fichier.size > MAX_PARTIE) {
            throw new Error(
              `Une partie pèse ${Math.ceil(p.fichier.size / 1048576)} Mo : 50 Mo au plus. Exporte l'épisode en 720p, puis réessaie.`,
            );
          }
          const numero = prochaine + i;
          const chemin = `${serie.id}/${numero}-${Date.now()}.mp4`;
          const taille = `${(p.fichier.size / 1048576).toFixed(1).replace(".", ",")} Mo`;
          const debutEnvoi = Date.now();
          await essayer(3, (essai) =>
            televerser("episodes", chemin, p.fichier, {
              progression: (x) => {
                envoiFraction = x;
                const s = (Date.now() - debutEnvoi) / 1000;
                const reste = x > 0.05 && s > 3 ? Math.round((s / x) * (1 - x)) : null;
                envoi = `Envoi de la partie ${numero} (${taille}) : ${Math.round(x * 100)} %${reste != null ? `, encore ~${dureeCourte(reste)}` : ""}${essai > 1 ? ` (essai ${essai})` : ""}`;
                afficher();
              },
            }),
          );
          try {
            await inserer("episodes", { serie_id: serie.id, numero, titre: null, video: chemin, duree: p.duree, gratuit: TOUT_GRATUIT || numero === 1 });
          } catch (err) {
            supprimerFichier("episodes", chemin);
            throw err.code === "23505" ? new Error(`La partie ${numero} existe déjà. Recharge la page, puis réessaie.`) : err;
          }
          envoyees += 1;
          envoiFraction = 0;
          envoi = `${envoyees} partie${envoyees > 1 ? "s" : ""} en ligne${total ? ` sur ${total}` : ""}`;
          afficher();
          onChange();
        }
      })();
      const decoupage = decouper(fichier, {
        progression: (_, m) => {
          prepa = m;
          afficher();
        },
        surPartie: (p, i, n) => {
          total = n;
          if (i === 0) {
            etape("envoi", "en-cours");
            enCours = "envoi";
          }
          file.push(p);
          reveil?.();
        },
      }).then(
        (r) => {
          etape("decoupe", "fait");
          prepa = null;
          afficher();
          return r;
        },
        (e) => {
          enCours = "decoupe";
          throw e;
        },
      ).finally(() => {
        decoupeFinie = true;
        reveil?.();
      });
      // Une erreur d'envoi arrête l'import tout de suite, sans attendre la découpe.
      const [{ parties }] = await Promise.all([decoupage, envoiParties]);
      await capturesEnvoyees;
      etape("envoi", "fait");
      onChange();

      // 4. L'IA.
      if (pret) {
        enCours = "analyse";
        detail(null);
        const analyse = await passeIA(serie, {
          pochette: sansPochette,
          etape: (c, s) => {
            if (s === "en-cours") enCours = c;
            etape(c, s);
          },
        });
        onIA(analyse);
      }
      setEtat((e) => ({
        ...e,
        fini: true,
        detail: `${parties.length} partie${parties.length > 1 ? "s" : ""} ajoutée${parties.length > 1 ? "s" : ""}${pret ? ", résumé et bannière prêts" : ""}.`,
        progression: null,
      }));
      onChange();
    } catch (err) {
      setEtat((e) => ({ ...e, etapes: { ...e.etapes, [enCours]: "erreur" }, erreur: err.message, progression: null }));
      onChange();
    }
  }

  return (
    <div className="ajout-partie pile import-ia">
      <div className="rangee rangee-espacee">
        <p className="ajout-partie-titre">
          <Icone nom="eclair" taille={18} /> Importer un épisode complet
        </p>
        {pret === false ? <span className="pastille-ia pastille-ia-off">IA non branchée</span> : pret ? <span className="pastille-ia">IA prête</span> : null}
      </div>
      <p className="texte-doux petit">
        Orci le découpe en parties d'environ 50 secondes (à partir de la partie {prochaine})
        {pret ? ", puis l'IA écrit le résumé, nomme les parties et dessine la bannière de la série." : "."}{" "}
        {TOUT_GRATUIT ? "Toutes les parties sont gratuites (période d'essai)." : "La partie 1 reste gratuite."}
      </p>
      {pret === false ? (
        <p className="texte-doux petit">
          Pour le résumé et la bannière automatiques, ajoute la clé <code>GEMINI_API_KEY</code> dans Supabase → Edge Functions → Secrets.
        </p>
      ) : null}
      <div className="rangee">
        <label className={`bouton bouton-or ${occupe ? "en-charge" : ""}`}>
          {occupe ? <span className="roue" aria-hidden="true" /> : <Icone nom="plus" taille={18} />}
          <span>Choisir l'épisode</span>
          <input type="file" accept="video/mp4,video/quicktime,video/webm,video/*" onChange={choisir} hidden disabled={occupe || pret === null} />
        </label>
      </div>

      {etat ? (
        <div className="pile import-ia-suivi" role="status">
          {etat.etapes && Object.keys(etat.etapes).length ? (
            <ol className="etapes-ia">
              {ETAPES.filter(([c]) => etat.etapes[c] && etat.etapes[c] !== "saute").map(([c, libelle]) => (
                <li key={c} className={`etape-ia etape-ia-${etat.etapes[c]}`}>
                  <span className="etape-ia-puce" aria-hidden="true">
                    {etat.etapes[c] === "fait" ? (
                      <Icone nom="coche" taille={14} />
                    ) : etat.etapes[c] === "en-cours" ? (
                      <span className="roue" />
                    ) : etat.etapes[c] === "erreur" ? (
                      <Icone nom="croix" taille={14} />
                    ) : null}
                  </span>
                  <span>{libelle}</span>
                </li>
              ))}
            </ol>
          ) : null}
          {etat.progression != null ? <progress value={etat.progression} max={1} /> : null}
          {etat.detail ? <p className={`petit ${etat.fini ? "texte-succes" : "texte-doux"}`}>{etat.detail}{!etat.fini && occupe ? " — garde cette page ouverte." : ""}</p> : null}
          {etat.erreur ? <p className="champ-aide champ-aide-erreur" role="alert">{etat.erreur}</p> : null}
        </div>
      ) : null}
    </div>
  );
}

export function PanneauIA({ serie, onChange, onIA }) {
  const pret = useIA();
  const [envoi, setEnvoi] = useState(null); // "analyse" | "banniere" | "pochette"
  const [message, setMessage] = useState(null);
  const importees = (serie.episodes ?? []).some((p) => !p.video.startsWith("youtube:"));

  async function lancer(quoi) {
    setEnvoi(quoi);
    setMessage(null);
    try {
      if (quoi === "analyse") {
        const r = await fonction("ia", { action: "analyser", serie_id: serie.id }, { admin: true });
        onIA(r);
        setMessage({ type: "succes", texte: `Résumé réécrit d'après ${r.parties_vues} partie${r.parties_vues > 1 ? "s" : ""}.` });
      } else {
        await fonction("ia", { action: "illustrer", serie_id: serie.id, format: quoi }, { admin: true });
        setMessage({ type: "succes", texte: quoi === "banniere" ? "Nouvelle bannière en place." : "Nouvelle pochette en place." });
      }
      onChange();
    } catch (err) {
      setMessage({ type: "erreur", texte: err.message });
    } finally {
      setEnvoi(null);
    }
  }

  // Une bannière faite à la main (Canva, générateur d'images…) : elle porte
  // en général le titre, d'où la case cochée d'avance.
  async function importerBanniere(ev) {
    const brut = ev.target.files?.[0];
    ev.target.value = "";
    if (!brut) return;
    if (!["image/jpeg", "image/png", "image/webp", "image/avif"].includes(typeImage(brut))) {
      setMessage({ type: "erreur", texte: "Choisis une image JPG, PNG ou WebP." });
      return;
    }
    setEnvoi("import");
    setMessage(null);
    try {
      const fichier = await imageAffiche(brut, { cote: 2000, qualite: 0.86 });
      if (fichier.size > 10 * 1024 * 1024) throw new Error("L'image dépasse 10 Mo. Réduis-la avant de l'envoyer.");
      const ext = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" }[fichier.type] ?? "jpg";
      const url = await televerserImage(`series/${serie.id}/banniere-${Date.now()}.${ext}`, fichier);
      await modifier("series", `id=eq.${serie.id}`, { banniere_url: url, banniere_titree: true });
      const ancienne = cheminStockage(serie.banniere_url, "medias");
      if (ancienne) supprimerFichier("medias", ancienne);
      setMessage({ type: "succes", texte: "Bannière en place." });
      onChange();
    } catch (err) {
      setMessage({ type: "erreur", texte: err.message });
    } finally {
      setEnvoi(null);
    }
  }

  async function basculerTitree() {
    setEnvoi("titree");
    try {
      await modifier("series", `id=eq.${serie.id}`, { banniere_titree: !serie.banniere_titree });
      onChange();
    } catch (err) {
      setMessage({ type: "erreur", texte: err.message });
    } finally {
      setEnvoi(null);
    }
  }

  async function retirerBanniere() {
    setEnvoi("retrait");
    try {
      await modifier("series", `id=eq.${serie.id}`, { banniere_url: null });
      const c = cheminStockage(serie.banniere_url, "medias");
      if (c) supprimerFichier("medias", c);
      onChange();
    } catch (err) {
      setMessage({ type: "erreur", texte: err.message });
    } finally {
      setEnvoi(null);
    }
  }

  const peutDessiner = pret && (importees || serie.synopsis || serie.captures?.length);
  return (
    <div className="pile banniere-admin">
      <p className="etiquette">Bannière de l'accueil</p>
      <div className="banniere-apercu">
        {serie.banniere_url ? (
          <img src={serie.banniere_url} alt="Bannière de la série" />
        ) : (
          <span className="texte-doux petit">
            {pret ? "Pas encore de bannière : importe la tienne, ou laisse l'IA la dessiner." : "Pas encore de bannière : importe la tienne."}
          </span>
        )}
      </div>
      <p className="texte-doux petit">
        Format 16:9 (par exemple 2000 × 1125). Elle remplit tout le cadre « À la une » de l'accueil. Une bannière avec le titre écrit dessus se montre en
        entier, partout ; sans titre, Orci l'écrit par-dessus, et sur téléphone la pochette prend le relais.
      </p>
      {serie.banniere_url ? (
        <label className="interrupteur">
          <input type="checkbox" checked={Boolean(serie.banniere_titree)} onChange={basculerTitree} disabled={Boolean(envoi)} />
          <span className="interrupteur-piste" aria-hidden="true" />
          <span>
            <strong>Le titre est déjà sur la bannière</strong>
            <span className="texte-doux petit bloc">{serie.banniere_titree ? "Orci ne le réécrit pas par-dessus." : "Orci écrit le titre sur la gauche de l'image."}</span>
          </span>
        </label>
      ) : null}
      <div className="rangee">
        <label className={`bouton bouton-discret ${envoi === "import" ? "en-charge" : ""}`}>
          {envoi === "import" ? <span className="roue" aria-hidden="true" /> : <Icone nom="plus" taille={18} />}
          <span>{serie.banniere_url ? "Changer la bannière" : "Importer ma bannière"}</span>
          <input type="file" accept="image/jpeg,image/png,image/webp,image/avif,.avif" onChange={importerBanniere} hidden disabled={Boolean(envoi)} />
        </label>
        {serie.banniere_url ? (
          <Bouton variante="discret" icone="poubelle" charge={envoi === "retrait"} disabled={Boolean(envoi)} onClick={retirerBanniere}>
            Retirer
          </Bouton>
        ) : null}
      </div>
      {pret ? (
        <div className="rangee">
          <Bouton variante="discret" icone="eclair" charge={envoi === "banniere"} disabled={Boolean(envoi) || !peutDessiner} onClick={() => lancer("banniere")}>
            {serie.banniere_url ? "Redessiner la bannière" : "Dessiner la bannière"}
          </Bouton>
          <Bouton variante="discret" icone="eclair" charge={envoi === "pochette"} disabled={Boolean(envoi) || !peutDessiner} onClick={() => lancer("pochette")}>
            {serie.pochette_url ? "Redessiner la pochette" : "Dessiner la pochette"}
          </Bouton>
          <Bouton variante="discret" icone="rafraichir" charge={envoi === "analyse"} disabled={Boolean(envoi) || !importees} onClick={() => lancer("analyse")}>
            Réécrire le résumé
          </Bouton>
        </div>
      ) : null}
      {envoi === "analyse" || envoi === "banniere" || envoi === "pochette" ? <p className="texte-doux petit">L'IA travaille (30 secondes à 1 minute)…</p> : null}
      {message ? (
        <p className={`petit ${message.type === "succes" ? "texte-succes" : "texte-alerte"}`} role="status">{message.texte}</p>
      ) : null}
    </div>
  );
}
