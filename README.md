# Mon ManyChat : bot Instagram « commente un mot-clé → reçois le lien en DM »

Ce bot remplace ManyChat : il tourne sur ton propre compte Cloudflare (gratuit pour commencer) et passe par l'**API officielle d'Instagram**.

**Ce qu'il fait :**

1. Quelqu'un commente ton mot-clé (ex. `GUIDE`) sous un post ou un reel.
2. Le bot répond en public sous le commentaire, avec une phrase tirée au hasard parmi tes variantes.
3. Il envoie un DM avec un bouton qui ouvre ton lien.
4. Si la personne n'a pas ouvert le lien, il lui envoie **une** relance (seulement si elle t'a écrit entre-temps, voir les règles).
5. Le tableau de bord affiche les commentaires, les DM, les clics et le journal.

![Tableau de bord en mode essai](docs/tableau-de-bord-essai.png)

---

## Étapes 1 et 2 : le bot est construit et testé en mode essai ✅

Le code est dans ce dépôt et a été testé en **mode essai** (`DRY_RUN = "true"`) : rien n'est envoyé à Instagram, tout est simulé et écrit dans le journal.

```bash
npm install
cp .dev.vars.example .dev.vars
npm run db:local          # crée la base locale
npm run dev:test          # lance le bot en local (laisse ce terminal ouvert)
npm run test:essai        # dans un 2e terminal : 17 vérifications
```

Le tableau de bord local est sur http://localhost:8787/dashboard (mot de passe `essai`, identifiant au choix).

---

## Étape 3 : passe ton compte en pro et crée ton appli Meta

1. Dans Instagram : **Réglages → Type de compte et outils → Passer à un compte professionnel** (Créateur ou Entreprise). Le compte doit être **public**.
2. Va sur **https://developers.facebook.com/apps** → **Créer une appli**.
3. Cas d'usage : **« Gérer les messages et le contenu sur Instagram »**.
4. Dans **Instagram → Configuration de l'API avec la connexion Instagram**, ajoute les autorisations :
   - `instagram_business_basic`
   - `instagram_business_manage_comments` (commentaires)
   - `instagram_business_manage_messages` (messages)
5. Note la **clé secrète de l'appli Instagram** (Instagram app secret).

## Étape 4 : mets ton bot en ligne chez Cloudflare

Crée un compte gratuit sur https://dash.cloudflare.com, puis dans ce dossier :

```bash
npx wrangler login
npx wrangler d1 create mon_manychat
```

Copie l'`database_id` affiché dans `wrangler.toml`, puis :

```bash
npm run db:remote                                  # crée les tables en ligne
npx wrangler secret put WEBHOOK_VERIFY_TOKEN        # invente un mot de passe, ex. lucas-2026-xyz
npx wrangler secret put IG_APP_SECRET               # la clé secrète de l'étape 3
npx wrangler secret put DASHBOARD_PASSWORD          # le mot de passe de ton tableau de bord
npm run deploy
```

Wrangler affiche l'adresse du bot, du type `https://mon-manychat.<ton-sous-domaine>.workers.dev`.
Mets aussi `OWNER_NAME` et `CONTACT_EMAIL` dans `wrangler.toml` (ils s'affichent sur la page de confidentialité).

> La formule gratuite de Cloudflare suffit pour tester. Pour un vrai usage, la formule Workers Paid coûte 5 $ par mois. Rien ne passe en payant sans que tu le choisisses dans Cloudflare.

## Étape 5 : branche Instagram

Dans ton appli Meta (**Instagram → Configuration de l'API**) :

1. **Génère le jeton d'accès** de ton compte Instagram, puis :
   ```bash
   npx wrangler secret put IG_ACCESS_TOKEN
   ```
   Le bot renouvelle ensuite ce jeton tout seul chaque semaine (il expire au bout de 60 jours sinon).
2. **Webhooks** :
   - URL de rappel : `https://mon-manychat.<ton-sous-domaine>.workers.dev/webhook`
   - Jeton de vérification : la valeur de `WEBHOOK_VERIFY_TOKEN`
   - Abonne-toi aux champs **`comments`**, **`messages`** et **`messaging_postbacks`**.
3. **Paramètres de l'appli → De base** :
   - URL de la politique de confidentialité : `https://…workers.dev/privacy`
   - Instructions de suppression des données : `https://…workers.dev/data-deletion`
4. Passe l'appli en **« Live »**.

## Étape 6 : autorise les messages et teste

1. Sur ton téléphone : **Instagram → Réglages → Messages et réponses aux stories → Contrôle des messages → Outils connectés** → active l'accès.
2. Ouvre le tableau de bord (`https://…workers.dev/dashboard`) et **ajoute ton mot-clé** (texte du DM, bouton, lien, relance).
3. Toujours en mode essai, utilise « Simuler un commentaire » pour vérifier les textes.
4. Quand tout est bon : mets `DRY_RUN = "false"` dans `wrangler.toml` puis `npm run deploy`.
5. **Test avec un deuxième compte** : commente le mot-clé sous un de tes reels.
   - ✅ Tu vois la réponse publique sous ton commentaire.
   - ✅ Tu reçois le DM avec le bouton.
   - ✅ Le bouton ouvre bien ton lien (et le clic apparaît dans le tableau de bord).

---

## Les règles à respecter (intégrées au bot)

| Règle Instagram | Ce que fait le bot |
|---|---|
| Jamais ManyChat et ton bot sur le même post (sinon deux DM) | À toi de désactiver ManyChat sur les posts gérés par ce bot. Tu peux limiter un mot-clé à un seul post avec « ID du post ». |
| Un seul message privé par commentaire, dans les 7 jours | Un DM maximum par personne et par post, les doublons de webhook sont ignorés, et un commentaire de plus de 7 jours expire. |
| Environ 750 réponses par heure | Au-delà de `RATE_LIMIT_PER_HOUR` (700), les commentaires passent en file d'attente et partent au fil de l'eau (toutes les 10 min). |
| Pas de 2e message sans réponse de la personne (fenêtre de 24 h) | La relance n'est envoyée que si la personne a écrit dans les dernières 24 h, une seule fois. Astuce : finis ton DM par « Réponds OK si tu veux d'autres ressources ». |
| Jamais d'outil qui se connecte avec ton mot de passe Instagram | Le bot utilise uniquement le jeton officiel de l'API, jamais ton mot de passe. |

Autres protections : la signature des webhooks est vérifiée (`IG_APP_SECRET`), le bot ignore ses propres commentaires, le tableau de bord est protégé par mot de passe, et les liens suivis ne redirigent que vers les liens que tu as enregistrés. Si quelqu'un t'écrit « SUPPRIMER » en DM, toutes ses données sont effacées.

## Structure

```
src/index.js       routes : webhook, lien suivi /r/…, pages, cron
src/bot.js         logique : mot-clé, réponse, DM, doublons, limite, relance
src/instagram.js   appels à l'API Instagram (+ mode essai, renouvellement du jeton)
src/dashboard.js   tableau de bord
src/pages.js       confidentialité / suppression des données
schema.sql         tables D1
scripts/test-essai.mjs  test de bout en bout en mode essai
```
