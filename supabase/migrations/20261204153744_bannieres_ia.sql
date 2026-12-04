-- Orci — la bannière des séries, dessinée par l'IA.
--
-- Un créateur importe un épisode complet : le studio le découpe en parties
-- d'environ 50 secondes, en tire quelques images (`captures`), puis la
-- fonction `ia` fait regarder les parties à Gemini (résumé, genre, titres) et
-- dessine la bannière (16:9) de la série d'après ces images. La bannière
-- couvre tout le héros « À la une » de l'accueil.

alter table public.series add column if not exists banniere_url text;
alter table public.series add column if not exists captures jsonb not null default '[]'::jsonb
  check (jsonb_typeof(captures) = 'array');
-- Une bannière faite à la main porte souvent déjà le titre de la série, en
-- grand : l'accueil la montre alors en entier, sans écrire le titre par-dessus.
alter table public.series add column if not exists banniere_titree boolean not null default false;
-- Ce que l'IA a retenu de la série (description des personnages, du décor, de
-- l'ambiance) : la bannière se redessine sans refaire regarder les vidéos.
alter table public.series add column if not exists ia jsonb;

-- Une image générée pèse 1 à 4 Mo en PNG : le seau des images passe à 10 Mo.
update storage.buckets set file_size_limit = 10485760 where id = 'medias' and file_size_limit < 10485760;

create or replace function public.catalogue() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'series', coalesce((
      select jsonb_agg(jsonb_build_object(
               'slug', s.slug, 'titre', s.titre, 'synopsis', s.synopsis, 'genre', s.genre,
               'pochette_url', s.pochette_url, 'banniere_url', s.banniere_url, 'banniere_titree', s.banniere_titree,
               'nouveaute', p.nouveaute, 'lectures', s.lectures,
               'parties', coalesce(p.parties, '[]'::jsonb)
             ) order by coalesce(p.nouveaute, s.created_at) desc)
        from public.series s
        left join lateral (
          select jsonb_agg(jsonb_build_object('numero', e.numero, 'titre', e.titre, 'duree', e.duree, 'gratuit', e.gratuit)
                           order by e.numero) as parties,
                 max(e.created_at) as nouveaute
            from public.episodes e
           where e.serie_id = s.id
        ) p on true
       where s.publiee
    ), '[]'::jsonb),
    'premium', (
      select jsonb_build_object('id', o.id, 'slug', o.slug, 'titre', o.titre, 'prix', o.prix,
                                'facturation', o.facturation, 'duree_jours', o.duree_jours)
        from public.offres o
       where o.publiee and o.series
       order by o.created_at
       limit 1
    ),
    'formateur', (
      select jsonb_build_object('nom', f.nom, 'whatsapp', f.whatsapp)
        from public.formateurs f
       order by f.created_at
       limit 1
    )
  )
$$;

grant execute on function public.catalogue() to anon, authenticated;
