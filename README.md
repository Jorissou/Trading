# Trading

Desk de trading (PWA) : installable sur l'écran d'accueil et sur le PC, fonctionne hors connexion, synchronisé via Supabase.
Appli à part entière, séparée de Budget, Camion et Cuisine : ses propres tables et sa propre fonction (seul le compte Supabase est le même).

- **Desk** : la journée en heure de Paris (nuit, Londres, séance US), les annonces du jour, les news, la semaine. Les grosses annonces (3 étoiles) sont en rouge, avec un bandeau et un compte à rebours en haut.
- **Risque du jour** : ce qu'il reste avant la perte max de session et la marge avant 24 000 $, calculés à partir du journal.
- **Avant de trader** : check-list remise à zéro chaque jour.
- **Coach** : l'IA lit les captures d'écran et le plan de la session, et dit ce qui tient et ce qui coince, à partir de la stratégie enregistrée.
- **Journal** : les trades avec points, R et dollars, et les statistiques.
- **Alertes** : notification X minutes avant chaque grosse annonce et résumé du matin en semaine (Réglages).

Le calendrier et les news sont remplis chaque matin de semaine vers 7h40 par une tâche programmée de Claude (table `trading_brief`).

Fichiers :
- `index.html` : toute l'appli (données dans la table `trading_docs`)
- `config.js` : URL et clé publique Supabase
- `supabase/trading.sql` : tables et réveil des alertes (déjà appliqués)
- `supabase/fonction-trading.ts` : fonction Supabase `Trading` (coach IA, alertes). Secret utilisé : `ANTHROPIC_API_KEY` (déjà présent pour Cuisine).
