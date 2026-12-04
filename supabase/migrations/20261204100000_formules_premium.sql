-- Orci — deux formules Premium : 2 semaines à 1 900 FCFA, 1 mois à 4 900 FCFA.
--
-- Chaque formule est une offre (offres.series = true) : la fonction `acces`
-- ouvre les parties Premium pour n'importe laquelle, et un paiement allonge
-- l'accès de la durée de SA formule. L'offre « premium » d'origine devient la
-- formule d'un mois ; celle de deux semaines la rejoint.
--
-- Le catalogue garde « premium » (la première offre, qui compte les visites)
-- et y ajoute « formules », de la plus courte à la plus longue.

update public.offres
   set titre = 'Premium · 1 mois',
       sous_titre = 'La suite de toutes les séries pendant 1 mois.',
       prix = 4900,
       facturation = 'mensuel',
       duree_jours = 30
 where slug = 'premium' and series;

insert into public.offres (formateur_id, slug, titre, sous_titre, prix, devise, facturation, duree_jours, publiee, series)
select o.formateur_id,
       'premium-2-semaines',
       'Premium · 2 semaines',
       'La suite de toutes les séries pendant 2 semaines.',
       1900,
       o.devise,
       'mensuel',
       14,
       true,
       true
  from public.offres o
 where o.slug = 'premium' and o.series
on conflict (slug) do nothing;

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
                                'facturation', o.facturation, 'duree_jours', o.duree_jours,
                                'formules', (
                                  select jsonb_agg(jsonb_build_object('id', x.id, 'slug', x.slug, 'titre', x.titre,
                                                                      'prix', x.prix, 'facturation', x.facturation,
                                                                      'duree_jours', x.duree_jours)
                                                   order by x.duree_jours, x.prix)
                                    from public.offres x
                                   where x.publiee and x.series
                                ))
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
