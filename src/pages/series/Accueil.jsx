// L'accueil : la série à la une, les genres, où reprendre, le Top, le passe
// Premium, puis les rangées de séries (nouveautés, puis un genre par rangée).

import { useState } from "react";
import { duree, fcfa } from "../../lib/format.js";
import { Lien } from "../../lib/routeur.jsx";
import { basculerListe, maListe, partieVue, positionLecture } from "../../lib/visiteur.js";
import { Icone, useDonnees, useTitre } from "../../ui.jsx";
import {
  APropos,
  aReprendre,
  chargerCatalogue,
  ChoixPremium,
  Coquille,
  ErreurChargement,
  genresDe,
  formulesPremium,
  jetonPremium,
  PageChargement,
  prixDepuis,
  PucesGenres,
  Rangee,
  Reprendre,
  texteGratuites,
  useVue,
} from "./commun.jsx";

export default function Accueil() {
  const { donnees: c, erreur, charge, recharger } = useDonnees(chargerCatalogue, []);
  useTitre("Orci · Mini-séries IA en français");
  useVue(c?.premium?.id);

  if (charge && !c) return <PageChargement />;
  if (!c) return <ErreurChargement erreur={erreur} recharger={recharger} />;

  const { series, premium } = c;
  const jeton = jetonPremium(premium);
  const genres = genresDe(series);
  const reprendre = aReprendre(series);
  // Le Top ne montre que des séries réellement lancées, la plus regardée d'abord.
  const top = series
    .filter((s) => s.lectures > 0)
    .sort((a, b) => b.lectures - a.lectures)
    .slice(0, 10);
  const parGenre = genres.map((g) => [g, series.filter((s) => s.genre === g)]).filter(([, l]) => l.length >= 2);
  // À la une : la série la plus regardée, sinon la plus récente, pourvu
  // qu'elle ait une image et au moins une partie. Une série avec sa bannière
  // passe devant : elle remplit tout le cadre.
  // À la une : d'abord une série qu'on peut regarder, sinon une série annoncée
  // (publiée avant ses parties) qui a déjà sa bannière.
  const candidates = [...top, ...series].filter((s) => s.parties.length);
  const vedette =
    candidates.find((s) => s.banniere_url) ?? candidates.find((s) => s.pochette_url) ?? series.find((s) => s.banniere_url) ?? null;

  return (
    <Coquille actif="/" premium={premium} jeton={jeton}>
      <section className="intro">
        <h1 className="intro-titre">Mini-séries IA en français</h1>
        <p className="intro-texte">Des histoires choc créées avec l'IA, en parties courtes. Tu as vu le début sur TikTok ? La suite est ici.</p>
        {vedette ? null : (
          <Lien href="/explorer" className="intro-lien">
            <span>Tu cherches une série précise ?</span>
            <strong>
              Explorer <Icone nom="fleche" taille={16} />
            </strong>
          </Lien>
        )}
      </section>

      {vedette ? <Heros key={vedette.slug} serie={vedette} tendance={vedette.lectures > 0} premiumActif={Boolean(jeton)} /> : null}
      {genres.length >= 2 ? <PucesGenres genres={genres} /> : null}
      {reprendre.length ? <Reprendre items={reprendre} /> : null}
      {top.length >= 2 ? <Rangee titre={`Top ${top.length} sur Orci`} series={top} classee /> : null}
      {premium && !jeton && series.length ? <PanneauPasse premium={premium} /> : null}

      {series.length ? (
        <Rangee titre="Nouveautés" series={series.slice(0, 12)} />
      ) : (
        <section className="bloc">
          <p className="vide">Les premières séries arrivent très bientôt.</p>
        </section>
      )}
      {parGenre.map(([g, l]) => (
        <Rangee key={g} titre={g} series={l} />
      ))}

      <APropos formateur={c.formateur} />
    </Coquille>
  );
}

/** « À la une » : une série, son affiche et le bouton pour la lancer ou la reprendre. */
function Heros({ serie, tendance, premiumActif }) {
  const [dansListe, setDansListe] = useState(() => maListe().includes(serie.slug));
  const parties = serie.parties;
  const n = parties.length;
  const pos = positionLecture(serie.slug);
  const reprise = parties.find((p) => p.numero === (pos?.numero ?? partieVue(serie.slug))) ?? null;
  const cible = reprise ?? parties[0] ?? null;
  const gratuites = premiumActif || !n ? null : texteGratuites(parties);
  const meta = !n ? "Bientôt sur Orci" : [reprise ? `Partie ${reprise.numero} sur ${n}` : `${n} partie${n > 1 ? "s" : ""}`, gratuites].filter(Boolean).join(" · ");

  // La bannière (16:9) couvre tout le cadre sur grand écran ; sur téléphone,
  // le cadre est vertical et la pochette (9:16) la remplace quand elle existe.
  // Une bannière qui porte déjà le titre se montre en entière, partout : le
  // titre n'est pas réécrit par-dessus et la pochette ne la remplace pas.
  const plein = Boolean(serie.banniere_url);
  const titree = plein && Boolean(serie.banniere_titree);
  const classes = ["heros", plein ? "heros-plein" : "", titree ? "heros-titree" : "", plein && !titree && serie.pochette_url ? "heros-avec-pochette" : ""]
    .filter(Boolean)
    .join(" ");

  return (
    <section className={classes} aria-label="À la une">
      <div className="heros-fond" aria-hidden="true">
        {plein ? <img className="heros-banniere" src={serie.banniere_url} alt="" decoding="async" fetchpriority="high" /> : null}
        {serie.pochette_url ? <img className="heros-pochette" src={serie.pochette_url} alt="" decoding="async" /> : null}
      </div>
      <div className="heros-grille">
        <div className="heros-texte">
          <div className="heros-puces">
            <span className="heros-surtitre">
              <Icone nom={!n ? "horloge" : tendance ? "flamme" : "etoile"} taille={15} /> {!n ? "Bientôt" : tendance ? "Tendance" : "Nouveau"}
            </span>
            {serie.genre ? (
              <Lien className="genre-pastille" href={`/explorer?genre=${encodeURIComponent(serie.genre)}`}>
                {serie.genre}
              </Lien>
            ) : null}
          </div>
          <h2 className={`heros-titre ${titree ? "cache-visuel" : ""}`}>{serie.titre}</h2>
          {serie.synopsis ? <p className="heros-resume">{serie.synopsis}</p> : null}
          <p className="heros-meta">{meta}</p>
          <div className="heros-actions">
            {cible ? (
              <Lien className="bouton bouton-blanc bouton-large" href={`/s/${serie.slug}/${cible.numero}`}>
                <Icone nom="lecture" taille={18} />
                <span>{reprise ? "Reprendre" : "Regarder"}</span>
              </Lien>
            ) : (
              <Lien className="bouton bouton-blanc bouton-large" href={`/s/${serie.slug}`}>
                <span>Bientôt</span>
              </Lien>
            )}
            <button
              type="button"
              className={`rond rond-grand rond-flou ${dansListe ? "actif" : ""}`}
              aria-pressed={dansListe}
              aria-label={dansListe ? `Retirer « ${serie.titre} » de ma liste` : `Ajouter « ${serie.titre} » à ma liste`}
              onClick={() => setDansListe(basculerListe(serie.slug))}
            >
              <Icone nom="signet" taille={21} />
            </button>
            <Lien className="rond rond-grand rond-flou" href={`/s/${serie.slug}`} aria-label={`La fiche de « ${serie.titre} »`}>
              <Icone nom="info" taille={21} />
            </Lien>
          </div>
        </div>
        {plein ? null : (
          <Lien className="heros-affiche" href={`/s/${serie.slug}`} tabIndex={-1} aria-hidden="true">
            <img src={serie.pochette_url} alt="" decoding="async" />
          </Lien>
        )}
      </div>
    </section>
  );
}

function PanneauPasse({ premium }) {
  const formules = formulesPremium(premium);
  return (
    <section className="panneau-passe" aria-label="Passe Premium">
      <p className="panneau-passe-label">
        <Icone nom="ticket" taille={18} /> Passe Premium
      </p>
      <h2>Toutes les suites, sans attendre.</h2>
      <p className="panneau-passe-prix">
        {formules.length > 1 ? `Dès ${fcfa(prixDepuis(premium))}` : `${fcfa(formules[0].prix)} pour ${duree(formules[0].duree_jours)}`}
      </p>
      <p className="panneau-passe-note">Sans renouvellement automatique. Paie avec Mobile Money.</p>
      <ChoixPremium premium={premium} depuis="/" />
    </section>
  );
}
