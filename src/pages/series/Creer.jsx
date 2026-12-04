// La page des créateurs, ouverte par le bouton + de la barre du bas : ce
// qu'Orci cherche, comment publier, et le contact WhatsApp. Le propriétaire
// connecté y trouve en plus le chemin de son Studio.

import { lienWhatsApp } from "../../lib/format.js";
import { Lien } from "../../lib/routeur.jsx";
import { sessionActuelle } from "../../lib/supa.js";
import { Icone, LienBouton, useDonnees, useTitre } from "../../ui.jsx";
import { chargerCatalogue, Coquille, ErreurChargement, jetonPremium, MarqueCreer, PageChargement, useVue } from "./commun.jsx";

const CRITERES = [
  "Des histoires africaines, en français, créées avec l'IA",
  "Des parties de quelques minutes, au format vertical du téléphone",
  "Une partie 1 qui donne envie de voir la suite",
  "Des images, des voix et des musiques que tu as le droit d'utiliser",
];

export default function Creer() {
  const { donnees: c, erreur, charge, recharger } = useDonnees(chargerCatalogue, []);
  useTitre("Créer · publie tes mini-séries IA · Orci");
  useVue(c?.premium?.id);
  // Une session Supabase dans ce navigateur, c'est celle du propriétaire.
  const proprietaire = Boolean(sessionActuelle());

  if (charge && !c) return <PageChargement />;
  if (!c) return <ErreurChargement erreur={erreur} recharger={recharger} />;

  const { premium, formateur } = c;
  const jeton = jetonPremium(premium);
  const contact = formateur?.whatsapp
    ? lienWhatsApp(formateur.whatsapp, "Bonjour, je crée des mini-séries avec l'IA et je veux les publier sur Orci.")
    : null;

  return (
    <Coquille actif="/creer" premium={premium} jeton={jeton}>
      {proprietaire ? (
        <section className="creer-studio" aria-label="Ton Studio">
          <p>
            <strong>Tu es connecté en propriétaire</strong>
            <span>Publie une série ou une nouvelle partie depuis ton Studio.</span>
          </p>
          <Lien className="bouton bouton-blanc" href="/admin/series">
            <span>Ouvrir le Studio</span>
          </Lien>
        </section>
      ) : (
        <section className="creer-studio" aria-label="Connexion au Studio">
          <p>
            <strong>Tu publies déjà sur Orci ?</strong>
            <span>Connecte-toi pour importer tes épisodes et gérer tes séries.</span>
          </p>
          <Lien className="bouton bouton-blanc" href="/connexion">
            <span>Se connecter au Studio</span>
          </Lien>
        </section>
      )}

      <section className="creer-tete">
        <MarqueCreer taille="grande" />
        <p className="creer-surtitre">Créateurs</p>
        <h1 className="intro-titre">Publie tes mini-séries sur Orci</h1>
        <p className="intro-texte">
          Tu crées des histoires avec l'IA ? Sur Orci, ceux qui ont vu ta partie 1 sur TikTok viennent regarder la suite.
        </p>
        {contact ? (
          <LienBouton variante="blanc" icone="bulle" href={contact} target="_blank" rel="noopener noreferrer">
            Je veux publier
          </LienBouton>
        ) : (
          <p className="creer-note">Les inscriptions des créateurs ouvrent très bientôt.</p>
        )}
      </section>

      <section className="bloc" aria-label="Comment ça marche">
        <h2 className="titre-bloc">Comment ça marche</h2>
        <ol className="creer-etapes">
          <li className="creer-etape">
            <strong>Écris-nous sur WhatsApp</strong>
            <span>Présente ta série : son titre, son genre, son nombre de parties.</span>
          </li>
          <li className="creer-etape">
            <strong>On la regarde ensemble</strong>
            <span>On vérifie que l'histoire tient en parties courtes, pensées pour le téléphone.</span>
          </li>
          <li className="creer-etape">
            <strong>Elle arrive sur Orci</strong>
            <span>Ta série a sa page, son affiche et sa place dans les rangées de l'accueil.</span>
          </li>
        </ol>
      </section>

      <section className="bloc" aria-label="Ce qu'on cherche">
        <h2 className="titre-bloc">Ce qu'on cherche</h2>
        <ul className="creer-criteres">
          {CRITERES.map((t) => (
            <li key={t}>
              <Icone nom="coche" taille={18} />
              <span>{t}</span>
            </li>
          ))}
        </ul>
        <p className="creer-note">Les conditions (partage des revenus, rythme de publication) se décident avec toi, avant la mise en ligne.</p>
      </section>
    </Coquille>
  );
}
