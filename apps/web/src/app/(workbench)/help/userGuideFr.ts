// 法语版用户与工程师指南：章节 id 与中文版（helpContent 的 user-guide）、英文版（userGuideEn）一一对应，便于各种语言之间互相定位。
// 块类型、表格的列数与英文版相同，由 helpContent.test.ts 守住。这一份是按英文版逐句翻译后回写生成的：
// 改内容时先改中文版与英文版，再同步到这里。引号里写的是界面在这种语言下的叫法；账号安全那一节的表格里，括号中是英文叫法
import type { HelpPart } from './helpContent'

export const userGuideFr: HelpPart = {
  id: 'user-guide',
  title: "Guide de l'utilisateur et de l'ingénieur",
  description:
    'Pour les utilisateurs et les ingénieurs composants au quotidien : connexion, conversion BOM, maintenance des règles et administration.',
  chapters: [
    {
      id: 'ug-start',
      title: '1. Premiers pas',
      sections: [
        {
          id: 'ug-overview',
          title: "1.1 Vue d'ensemble de la plateforme",
          blocks: [
            {
              type: 'para',
              text: 'AutoBOM est un atelier de conversion des BOM : les feuilles BOM des clients sont analysées et normalisées, appariées avec votre bibliothèque de composants, revues ligne par ligne par les ingénieurs, puis exportées sous forme de BOM converti. Chaque étape est traçable et auditée. Le sélecteur de langue de l\'en-tête s\'ouvre en cliquant sur le nom de la langue actuelle et propose les six langues ; l\'atelier et le back-office partagent ce choix, et les messages d\'erreur, ce guide, les fichiers exportés et l\'e-mail de code de vérification suivent la même langue. L\'icône de thème au bas de la barre latérale (un soleil en clair, une lune en sombre) bascule entre clair et sombre à chaque clic ; sans choix enregistré, elle suit le système, ce qu\'indique un petit point en bas à droite de l\'icône ; après un choix manuel, Maj + clic sur l\'icône revient au suivi du système. Le choix est conservé dans votre navigateur.',
            },
            {
              type: 'table',
              head: ['Domaine', 'Ce que ça résout', 'Où'],
              rows: [
                [
                  'Conversion BOM',
                  'Téléversement → analyse → appariement → revue manuelle → export',
                  'Atelier / Conversion BOM',
                ],
                [
                  'Projets et clients',
                  "Regrouper les BOM d'un client par projet (modèle) ; conserver les préférences de chaque client (modèle d'export préféré, profil d'appariement préféré, stratégie de substituts, délai de revue, marques préférées, approbation à quatre yeux)",
                  'Atelier / Projets',
                ],
                [
                  'File de revue',
                  'Traiter la revue manuelle par priorité et échéance : triage, prise en charge, affectation',
                  'Atelier / File de revue',
                ],
                [
                  'Notifications et rappels',
                  'Affectations, libérations, échéances proches et retards, plus commentaires, approbation à quatre yeux, demandes de modification de composants, conversions terminées, résultats de synchronisation automatique et rappels de quota API — chacun renvoie à son enregistrement',
                  "Cloche dans l'en-tête / Notifications",
                ],
                [
                  'Atelier de revue',
                  'Traiter un BOM ligne par ligne au clavier ; appliquer une décision aux lignes cochées et annuler un lot',
                  '« Ouvrir » dans la file de revue / page de détail du BOM',
                ],
                [
                  'Devis',
                  'Transformer un BOM apparié en devis : coût, majoration, taxes, marge et économies potentielles ; chiffrage en lot, export Excel, PDF client et comparaison ligne à ligne de deux calculs',
                  'Atelier / Devis',
                ],
                [
                  'Livraisons et rapports',
                  "Générer des paquets de livraison consignés dans le registre des livraisons ; rapports d'exploitation, de qualité et des réviseurs, envoyés selon un calendrier",
                  'Atelier / Rapports et livraisons',
                ],
                [
                  'Synchronisation avec les systèmes externes',
                  'Pousser les résultats convertis vers Odoo / Jira / Confluence, ou vers vos propres systèmes par webhook ; synchronisation automatique dès la fin de la conversion',
                  "Barre de synchronisation sur la page de détail du BOM / console d'intégration du back-office",
                ],
                [
                  'Consultation des données',
                  "Trouver des composants et consulter les exécutions d'appariement",
                  "Atelier / Recherche de composants, Exécutions d'appariement",
                ],
                [
                  'Gouvernance des données composants',
                  'Liste des champs manquants, fusion des doublons, modèles de catégories et fabricants, soumission et décision des demandes de modification de composants',
                  'Atelier / Recherche de composants → Gouvernance des données et catégories',
                ],
                [
                  'Centre de règles',
                  "Tables de vérité clients, opérateurs d'expressions régulières et versions de règles",
                  'Barre latérale / Règles',
                ],
                [
                  'API ouverte',
                  'Téléverser des BOM et récupérer les résultats depuis un programme avec une clé API : portées, limitation de débit, quota quotidien et idempotence ; SDK Python / Node',
                  "Documentation / Spécification d'utilisation de l'API ouverte",
                ],
                [
                  'Sécurité du compte',
                  "Vérification en deux étapes, langue des notifications, déconnexion des sessions, authentification unique, mon utilisation de l'API",
                  "Menu du compte dans l'en-tête / Sécurité du compte",
                ],
                [
                  'Administration',
                  "Tâches d'import, utilisateurs, rôles, journaux d'audit, console d'intégration, paramètres système, console de supervision et maintenance des données",
                  'Barre latérale / Administration',
                ],
              ],
            },
            {
              type: 'para',
              text: "La page de vue d'ensemble place le travail au premier plan : la liste de travail de revue recense tous les BOM ayant encore des lignes en attente de revue, triés par nombre. « Réviser » ouvre le BOM filtré sur les seules lignes en attente.",
            },
            {
              type: 'para',
                text: "Dans tout l'espace de travail (pages de liste, pages de détail, atelier de revue, rapports, etc.), faites glisser le bord droit d'une cellule d'en-tête pour changer la largeur de cette colonne (le contenu long n'est plus tronqué) ; double-cliquez sur ce bord pour rétablir les largeurs par défaut du tableau. Les largeurs choisies sont conservées dans votre navigateur et réutilisées la prochaine fois que vous ouvrez le même tableau. Les colonnes masquées sur écran étroit ne sont pas comptées, et ce que vous ajustez sur un écran étroit et sur un écran large est conservé séparément. Ne sont pas concernés : les tableaux dont les cellules d'en-tête sont fusionnées ; les tableaux dont les colonnes changent selon les données (l'aperçu d'un modèle d'export, les tableaux de contenu du centre d'aide, les petits tableaux de l'onglet « Synthèse » d'un devis) ; et les tableaux affichés groupe par groupe dans l'onglet « Doublons » de la gouvernance des données composants. Les tableaux des pages que l'application ajoute elle-même au panneau d'administration (la console de supervision, la console d'intégration, la maintenance des données, les benchmarks et la qualité des règles, le détail d'une tâche d'import, la comparaison des changements d'un journal d'audit, les essais des opérateurs d'expressions régulières) le permettent aussi ; les listes et les pages de document fournies avec le panneau d'administration ne le permettent pas. Le tableau « Diagnostics système » de la console de supervision n'a pas de ligne d'en-tête et n'est pas concerné.",
            },
          ],
        },
        {
          id: 'ug-quickstart',
          title: '1.2 Démarrage rapide (première conversion en cinq étapes)',
          blocks: [
            {
              type: 'para',
              text: 'Un nouvel utilisateur réalise une première conversion en une dizaine de minutes :',
            },
            {
              type: 'steps',
              items: [
                "Connectez-vous avec le compte fourni par votre administrateur (mot de passe ou code SMS). L'en-tête affiche qui est connecté ; sur un ordinateur partagé, cliquez sur « Déconnexion » une fois terminé — la session est révoquée côté serveur.",
                "Ouvrez « Conversion BOM » : choisissez le client, sélectionnez un fichier .xlsx/.xlsm, choisissez au besoin un profil d'import, puis soumettez.",
                "Une fois la tâche créée, suivez « Voir le détail de la tâche » jusqu'à ce que le statut passe à Terminé.",
                "Ouvrez la page de détail du BOM et passez à l'onglet « Candidats » pour confirmer les candidats ligne par ligne. Utilisez la liste de travail de la vue d'ensemble pour aller directement aux lignes en attente.",
                'Cliquez sur « Export », puis sur « Télécharger le résultat » pour obtenir le fichier BOM converti.',
              ],
            },
            {
              type: 'para',
              text: "Pas de compte ni de BOM sous la main : dans un déploiement avec la démonstration en ligne, la page « Démonstration en ligne » du site public indique le compte d'essai public et son mot de passe, et les données de démonstration sont déjà en place après la connexion. Pour téléverser sans fichier à vous, choisissez l'un des exemples fournis sous « Essayer un fichier d'exemple » sur la page Conversion BOM, cliquez sur « Utiliser », choisissez le client et soumettez. Tout ce qui suit est exactement identique à un téléversement manuel (voir 2.1).",
            },
            {
              type: 'note',
              text: 'Les utilisateurs ordinaires ne voient que les BOM de leur portée client. Si une tâche est absente, demandez à un administrateur de vérifier la portée client du compte.',
            },
          ],
        },
        {
          id: 'ug-account',
          title: '1.3 Comptes, rôles et portée client',
          blocks: [
            {
              type: 'table',
              head: ['Rôle', 'Peut faire', 'Ne peut pas voir ni faire'],
              rows: [
                [
                  'Administrateur système',
                  'Tout : utilisateurs, rôles, publication des versions de règles, intégrations et clés API, maintenance des données',
                  '—',
                ],
                [
                  'Ingénieur composants',
                  "Conversion BOM, règles (tables de vérité, opérateurs), tâches d'import, gouvernance des composants, maintenance des données",
                  'Gestion des utilisateurs et des rôles, publication des versions de règles',
                ],
                [
                  'Utilisateur',
                  "Téléverser, réviser et exporter les BOM des clients attribués ; projets et rapports ; ses propres règles d'expressions régulières ; ses propres bibliothèques de composants",
                  'Devis, tables de vérité et versions de règles, prix, administration',
                ],
                [
                  'Auditeur en lecture seule',
                  "Tout consulter, en lecture seule (journaux d'audit et devis inclus)",
                  'Toute modification',
                ],
              ],
            },
            {
              type: 'para',
              text: "La connexion se fait de trois façons : par mot de passe ; par numéro de téléphone et code SMS (le numéro doit être enregistré par un administrateur ; lorsque le déploiement n'a pas de service SMS fonctionnel, la page de connexion ne propose pas cette méthode) ; et, lorsque des administrateurs ont configuré la connexion d'entreprise, un bouton par fournisseur sur la page de connexion (chacun affiche le nom que l'administrateur lui a donné). Mot de passe oublié : utilisez « Mot de passe oublié ? » sur la page de connexion pour réinitialiser par lien e-mail ou code SMS (lorsque le déploiement n'a pas de service e-mail ou SMS fonctionnel, la page indique que le service n'est pas configuré). Après 5 mots de passe erronés d'affilée, le compte est verrouillé temporairement pendant 10 minutes ; la page indique combien de temps attendre, et la connexion par code SMS reste possible. Une adresse e-mail sans compte reçoit le même message après le même nombre de mots de passe erronés. Sur un déploiement avec une démonstration en ligne publique, le compte d'essai publié n'est pas verrouillé. Contactez un administrateur si le compte est désactivé ou verrouillé.",
            },
            {
              type: 'para',
              text: "Quand l'auto-inscription est activée, la page d'inscription propose deux voies : la voie code e-mail (saisissez votre adresse e-mail, un nom affiché et un mot de passe, acceptez les conditions d'utilisation et terminez avec le code à 6 chiffres reçu par e-mail) ; et, lorsque le déploiement dispose d'un service SMS fonctionnel, la voie numéro de téléphone (recevez un code SMS ; le compte devient actif à l'envoi). Quand un administrateur a défini un code d'invitation à l'inscription dans les paramètres système, il faut le saisir correctement pour s'inscrire (sensible à la casse) ; sans code défini, le formulaire n'a pas ce champ. Un compte auto-inscrit est toujours un utilisateur ordinaire sans aucune portée client ; un administrateur doit lui accorder des clients sous « Utilisateurs » dans le back-office avant qu'il puisse téléverser des BOM. Les administrateurs peuvent aussi désactiver l'auto-inscription dans les paramètres système ; la voie e-mail se masque tant que le déploiement n'a pas de service e-mail fonctionnel et la voie téléphone n'apparaît pas sans service SMS fonctionnel, et toutes deux reviennent dès que le service est configuré. Les entrées de la barre latérale suivent les points d'autorisation : une entrée dont vous ne détenez pas le point d'autorisation n'apparaît pas du tout, au lieu d'échouer seulement après le clic. Sur un écran large, le bouton placé à côté de la marque en haut de la barre latérale la replie en une bande d'icônes (mémorisé dans votre navigateur) ; dans une fenêtre plus étroite (1200 px ou moins), la barre latérale devient un tiroir — ouvrez-le avec le bouton de menu de la barre supérieure ; il se ferme quand vous changez de page, appuyez sur Échap ou cliquez sur le fond. Les points d'autorisation qu'accorde un rôle, et le fait que sa portée des données couvre tout ou des clients choisis, se configurent par un administrateur système sous « Rôles et autorisations » dans le back-office — sans modification de code.",
            },
            {
              type: 'note',
              text: 'Le point coloré en bas de la barre latérale affiche la santé des services : vert = opérationnel, jaune = partiellement dégradé, rouge = injoignable. Survolez pour le détail.',
            },
          ],
        },
        {
          id: 'ug-profile',
          title: '1.4 Profil, favoris et mes BOM',
          blocks: [
            {
              type: 'para',
              text: "Le « Profil » du menu du compte dans l'en-tête de page (/account/profile) gère la façon dont vous apparaissez aux autres : le nom affiché (qui remplace l'adresse e-mail dans l'en-tête de page et le menu du compte dès qu'il est défini, 40 caractères au plus), le poste, l'organisation et l'avatar.",
            },
            {
              type: 'table',
              head: ['Fonctionnalité', "Comment l'utiliser"],
              rows: [
                [
                  'Avatar',
                  "Choisissez un fichier PNG / JPEG / WebP (512 Ko au plus) et téléversez-le : le serveur vérifie l'en-tête du fichier puis l'accepte, le recadre en carré centré et produit un original WebP de 384 pixels ; l'aperçu carré de la page montre exactement le recadrage, et les pages demandent les tailles 96 / 192 / 384 selon les besoins. L'en-tête se met à jour dès le changement ; « Supprimer l'avatar » supprime le fichier stocké et son enregistrement, et vous rend le cercle d'initiales",
                ],
                [
                  'Identifiant utilisateur',
                  "Un identifiant fixe généré à la création du compte (un U suivi de 8 caractères), unique et non modifiable. Partagez-le plutôt que votre e-mail pour que quelqu'un trouve votre profil — ni l'adresse de l'avatar ni l'en-tête n'affichent votre e-mail. « Copier », juste à côté, le copie dans le presse-papiers",
                ],
                [
                  'E-mail et téléphone',
                  "En lecture seule sur cette page : demandez à un administrateur de changer le numéro de téléphone, et modifiez le mot de passe et la vérification en deux étapes sur la page de sécurité du compte. L'en-tête s'actualise dès l'enregistrement",
                ],
              ],
            },
            {
              type: 'para',
              text: "Favoris : la liste de recherche de composants et l'en-tête de la fiche d'un composant ont tous deux une étoile — cliquez sur « Ajouter aux favoris », cliquez à nouveau pour retirer. Les favoris sont propres à votre compte, un par composant, et cliquer plusieurs fois sur la même étoile ne provoque jamais d'erreur. « Mes favoris », dans le groupe « Compte » de la barre latérale (/account/favorites), liste les composants que vous avez mis en favori : code du composant, nom, fabricant, référence et la date, chaque ligne renvoyant à la fiche du composant. Supprimer votre compte supprime vos favoris, et supprimer un composant le retire de la liste de tout le monde.",
            },
            {
              type: 'para',
              text: "Mes BOM (/account/my-boms) comporte deux onglets : « Téléversées par moi » liste les BOM dont vous êtes le téléverseur ; « Revues par moi » liste les BOM où vous avez consigné une décision de revue (une ligne par BOM, avec l'heure de la revue la plus récente). Les deux onglets sont filtrés par votre portée des données — ce qui en sort n'apparaît pas ; les lignes renvoient à la fiche de la BOM.",
            },
          ],
        },
        {
          id: 'ug-security',
          title: '1.5 Sécurité du compte',
          blocks: [
            {
              type: 'para',
              text: "La page « Sécurité du compte » (/account/security, ouverte depuis le menu du compte dans l'en-tête de page) est votre page de réglages de sécurité personnelle. Ses libellés suivent la langue de l'interface ; le tableau liste les noms de l'interface française, avec le nom anglais entre parenthèses :",
            },
            {
              type: 'table',
              head: [
                "Fonctionnalité (nom français de l'interface, nom anglais entre parenthèses)",
                "Comment l'utiliser",
              ],
              rows: [
                [
                  'Vérification en deux étapes (Two-factor authentication)',
                  "En plus du mot de passe, vous saisissez un code à 6 chiffres d'une application d'authentification (il change toutes les 30 secondes ; Google Authenticator, Microsoft Authenticator et 1Password fonctionnent tous). « Activer la vérification en deux étapes » (Start enabling it) donne la clé Base32 : ajoutez-la à l'application d'authentification, conservez hors ligne les 8 codes de secours à usage unique (ils ne sont affichés qu'une seule fois), puis saisissez le code actuel et « Vérifier et activer » (confirm)",
                ],
                [
                  'Désactivation',
                  "Saisissez le code actuel ou un code de secours, puis « Désactiver la vérification en deux étapes » (disable it). Téléphone perdu et codes de secours épuisés : demandez à un administrateur détenant l'autorisation « Utilisateurs : gestion » de la désactiver pour vous dans le back-office",
                ],
                [
                  'Sessions actives (Active sessions)',
                  "Liste l'heure de connexion et l'expiration de chaque session. « Déconnecter » (Sign one session out) révoque aussitôt l'une d'elles — à utiliser après avoir oublié de vous déconnecter sur un ordinateur partagé ; « Déconnecter tous les appareils » (sign out everywhere) vous déconnecte sur tous les appareils, y compris celui-ci — à utiliser après un changement de mot de passe ou en cas de soupçon de prise de contrôle du compte",
                ],
                [
                  "Comptes d'entreprise (Enterprise accounts)",
                  "Lorsque des administrateurs ont configuré la connexion d'entreprise, ce bloc liste les identités externes liées à votre compte (fournisseur, date de liaison, dernière connexion) et propose de lier un nouveau fournisseur : cliquez sur « Lier » pour aller sur la page d'autorisation de l'entreprise, puis revenez. La dissociation demande deux confirmations ; un compte dont l'identité d'entreprise est son seul moyen de connexion restant ne peut pas la dissocier. La connexion d'entreprise ne remplace que l'étape de connexion ; les autorisations, les rôles et la portée client restent gérés dans AutoBOM. Quand un bouton de connexion d'entreprise de la page de connexion ne mène pas au bout, un court message s'affiche (dans la langue de l'interface) : la connexion d'entreprise est temporairement indisponible, contactez un administrateur (déploiement mal configuré ou service de l'entreprise injoignable) ; votre adresse e-mail n'a pas été vérifiée par l'entreprise ; aucune adresse e-mail utilisable n'a été renvoyée ; le compte n'est pas encore enregistré et un administrateur doit l'activer — aucun de ces messages ne révèle si cette adresse e-mail possède un compte. Si le compte est désactivé ou verrouillé, contactez un administrateur ; si un message demande de relancer la connexion, revenez à la page de connexion et cliquez à nouveau sur le bouton",
                ],
                [
                  'Langue des notifications (Notification language)',
                  "Les e-mails de notification qui vous sont envoyés (affectations et relances de revue, résultats d'approbation, mentions dans les commentaires, demandes de modification de composant, alertes de quota de clé API) sont rédigés dans la langue choisie ici. Tant que rien n'est choisi, la page affiche « Valeur par défaut du système (chinois) ». Choisissez une langue puis cliquez sur « Enregistrer » : le choix prend effet aussitôt et tous les e-mails envoyés ensuite l'utilisent. Ce réglage est distinct de la langue de l'interface dans l'en-tête de page ; la cloche et la page de notifications suivent la langue de l'interface",
                ],
                [
                  "Mon utilisation de l'API (My API usage)",
                  'Un lien vers /account/api-usage : les conversions du jour rapportées au quota quotidien de chaque clé API à votre nom, et les requêtes et conversions des 7 derniers jours, exportables en CSV',
                ],
              ],
            },
            {
              type: 'note',
              text: "Après l'activation de la vérification en deux étapes, la connexion gagne une étape : la connexion par mot de passe comme celle par code SMS demandent ensuite un code d'application d'authentification ou un code de secours (dans la connexion par SMS, après le code SMS). Les sessions déjà ouvertes restent valables, les clés API qui appellent l'API ouverte ne sont pas affectées, et l'authentification unique ne demande pas de code.",
            },
            {
              type: 'para',
              text: "La déconnexion comme la révocation d'une session suppriment l'enregistrement de session côté serveur, si bien que les jetons précédents cessent de fonctionner immédiatement. Une session « Se souvenir de moi » dure 30 jours, sinon 8 heures. Les connexions réussies, les connexions échouées (le compte essayé est consigné, jamais le mot de passe), les connexions bloquées par le statut du compte et les déconnexions vont toutes dans le journal d'audit. Le mot de passe par défaut qu'utilise l'administrateur initial dans le démarrage rapide est réservé à votre propre machine : un déploiement de production refuse la connexion avec ce mot de passe, et la page explique pourquoi et comment l'administrateur doit changer le mot de passe.",
            },
          ],
        },
      ],
    },
    {
      id: 'ug-bom',
      title: '2. Conversion BOM',
      sections: [
        {
          id: 'ug-upload',
          title: "2.1 Téléversement et tâches d'import",
          blocks: [
            {
              type: 'para',
              text: "Après le téléversement, le système stocke le fichier, reconnaît l'en-tête, analyse les lignes, extrait les paramètres et génère les candidats d'appariement. Téléverser deux fois le même fichier pour le même client est écarté comme doublon.",
            },
            {
              type: 'steps',
              items: [
                'Ouvrez « Conversion BOM » et choisissez le client auquel ce BOM appartient (obligatoire).',
                'Choisissez le fichier Excel (.xlsx et .xlsm pris en charge).',
                'Sous « Bibliothèque de composants », choisissez contre quelle bibliothèque ce BOM est apparié : la bibliothèque système ou une bibliothèque que vous avez créée (quand vous en avez une, elle est présélectionnée ; voir 3.2).',
                "Lorsque le client a des profils d'import (ligne d'en-tête, alias de colonnes, prétraitement), choisissez-en un ; sinon le profil par défaut du client est utilisé.",
                "Après la soumission, la page confirme la création de la tâche et renvoie à son détail ; l'analyse s'exécute dans la file d'attente en arrière-plan.",
                "Sur la page de détail de la tâche, suivez les compteurs de validation du staging, les lignes analysées et la progression de l'appariement ; un échec affiche une raison lisible.",
              ],
            },
            {
              type: 'para',
              text: "Avant le téléversement, cliquez sur « Aperçu de l'analyse avant téléversement » pour examiner les 10 premières lignes analysées et les lignes écartées, avec exactement le même analyseur que le Worker (rien n'est stocké). En cas d'en-têtes non standard, de lignes de totaux / DNP, ou pour dériver les quantités du nombre de repères, ouvrez « Règles → Profils d'import » depuis la barre latérale pour concevoir et prévisualiser visuellement des profils client, sans écrire de JSON à la main. Pour réutiliser ensemble une combinaison fixe de profil d'import, de profil d'appariement et de modèle d'export, regroupez-les sous « Règles → Profils de conversion » et appliquez-les en un clic lors du téléversement.",
            },
            {
              type: 'para',
              text: "Pas de BOM sous la main ? Utilisez « Essayer un fichier d'exemple » : la liste déroulante présente les BOM d'exemple fournis avec ce déploiement (les « Exemples recommandés » arrivent en premier, avec le nombre de lignes et leur cas d'usage ; les autres sont groupés par dossier). Choisissez-en un et cliquez sur « Utiliser » ; le fichier entre dans le flux de téléversement, et l'aperçu de l'analyse comme la soumission ne diffèrent en rien d'un fichier choisi vous-même. Les exemples recommandés portent leur client d'appartenance : une fois l'un d'eux choisi, le client bascule vers lui et la page l'indique ; choisissez vous-même un autre client si vous en préférez un autre. « Télécharger cet exemple » l'enregistre sur votre ordinateur, et « Revenir à mon propre fichier » remet le téléversement manuel. Les exemples suivent l'import normal : un même fichier n'est importé qu'une fois par client, et le téléverser à nouveau affiche le message selon lequel un BOM du même hash existe déjà. Ce bloc n'apparaît pas dans un déploiement sans répertoire d'exemples.",
            },
            {
              type: 'table',
              head: ['Message', 'Signification et conduite à tenir'],
              rows: [
                ['Type de fichier non pris en charge', 'Seuls .xlsx et .xlsm sont acceptés.'],
                [
                  'Le classeur ne peut pas être lu',
                  "Le fichier ne peut pas être ouvert : ce n'est pas un classeur Excel ouvrable, ou il est endommagé. Ouvrez-le dans Excel, enregistrez-le en .xlsx et téléversez cette version.",
                ],
                [
                  'Le fichier dépasse la taille limite',
                  "Fractionnez le classeur ou demandez à un administrateur d'augmenter la limite.",
                ],
                [
                  'Aucune ligne de données BOM reconnue',
                  "Vérifiez que l'en-tête contient des colonnes reconnaissables (PN client / repères / description) ou choisissez un profil d'import client.",
                ],
                [
                  'Votre compte ne peut pas convertir les BOM de ce client',
                  'Le client est hors de la portée du compte ; contactez un administrateur.',
                ],
              ],
            },
          ],
        },
        {
          id: 'ug-projects',
          title: '2.2 Projets et préférences client',
          blocks: [
            {
              type: 'para',
              text: "Un BOM appartient à un client ; un client a souvent plusieurs modèles ou projets, et chaque projet a plusieurs révisions (V1, V2, V3). « Atelier → Projets » dans la barre latérale regroupe les BOM d'un même projet et garde les réglages par défaut de chaque client au même endroit. Consulter cette page demande l'autorisation « Clients : consultation » ; créer, modifier et supprimer des projets et changer les préférences demande « Clients : modification », et le client doit être dans votre portée des données. « Clients » (Atelier → Clients, `/customers`, depuis v2.35.0) gère les données de base des clients sur une page dédiée : recherche par nom, code, alias ou notes et filtre par statut, création, modification et suppression de clients, import et export Excel (les imports passent par le staging et la file d’une tâche d’import) ; la consultation demande « Clients : consultation », l’écriture et l’import « Clients : modification » (l’import demande aussi « Import de données »).",
            },
            {
              type: 'table',
              head: ['Liste des projets', 'Ce que ça fait'],
              rows: [
                [
                  'Quatre chiffres en haut',
                  'Projets au total, projets en cours, BOM rattachés, et combien de ceux-ci attendent une revue',
                ],
                [
                  'Nouveau projet',
                  'Choisissez le client et saisissez un nom ; le code est généré à partir du nom si le champ reste vide. Le statut est En cours, En pause ou Archivé',
                ],
                [
                  'Modifier',
                  'Le renommage se répercute sur les BOM du projet ; le client ne peut plus être changé une fois que le projet a des BOM',
                ],
                [
                  'Supprimer',
                  "Demande d'abord une confirmation. Un projet qui a encore des BOM ne peut pas être supprimé — déplacez d'abord ces BOM vers un autre projet. Supprimer un projet ne touche ni les fichiers d'export générés ni les entrées d'audit",
                ],
              ],
            },
            {
              type: 'para',
              text: "La page de détail du projet liste toutes les révisions du projet avec leur statut et leur avancement de revue. « Téléverser un BOM pour ce projet » en haut ouvre la page de téléversement avec le projet présélectionné, le lien vers la file de revue ouvre la file filtrée sur le projet, et « Comparer les 2 dernières » apparaît lorsque le projet compte au moins deux BOM dont l'appariement est terminé et mène directement à la comparaison de versions.",
            },
            {
              type: 'para',
              text: "Un BOM peut être rattaché à un projet de trois façons : choisir le projet lors du téléversement ; le définir ou le changer pendant le triage dans la file de revue ; passer le champ projet à l'appel de l'API ouverte. Le rattachement ne joue que sur le regroupement et les filtres, pas sur la conversion elle-même. Lors du téléversement, vous pouvez aussi cocher le report automatique : une fois l'appariement terminé, les décisions des lignes inchangées sont reportées depuis le dernier BOM terminé de ce projet (cela demande l'autorisation « BOM : revue manuelle » et peut être désactivé globalement dans les paramètres système).",
            },
            {
              type: 'table',
              head: ['Préférence client (onglet « Préférences client »)', "Où ça s'applique"],
              rows: [
                [
                  "Modèle d'export préféré",
                  "À la génération d'un export ou d'un paquet de livraison sans modèle désigné : le modèle préféré du client → le modèle activé par défaut du client → le modèle activé par défaut au niveau global → la disposition traditionnelle à 30 colonnes",
                ],
                [
                  "Profil d'appariement préféré",
                  "Utilisé lorsqu'une exécution d'appariement démarre sans profil choisi explicitement (rien de sélectionné sur la page de téléversement, rien de lié par le profil de conversion, rien de choisi à la relance) ; viennent ensuite le profil activé par défaut du client → le profil activé par défaut au niveau global → la stratégie par défaut du système",
                ],
                [
                  'Stratégie de substituts',
                  "Les trois valeurs s'appliquent. « PN fabricant strict » coupe les quatre voies de substitution, l'appariement ne se fondant plus que sur la table de vérité et le PN fabricant (exact et alias) ; « Substituts à réviser en priorité » exige un motif écrit avant de confirmer un substitut, et les confirmations en lot ou en un clic sans motif laissent les lignes à substitut à un traitement ligne par ligne ; « Autoriser les substituts » marque les lignes à substitut et les confirme comme d'habitude",
                ],
                [
                  'Délai de revue (heures)',
                  "Fixe l'échéance à l'entrée des BOM de ce client dans la file de revue, avec rappels avant et après ; à vide, le délai de revue par défaut des paramètres système s'applique",
                ],
                [
                  'Marques préférées',
                  "Plusieurs marques séparées par des virgules ; ajoute un bonus de marque lorsque le profil d'appariement ne configure pas ses propres fabricants préférés",
                ],
                [
                  'Approbation à quatre yeux',
                  "Lorsqu'elle est activée, les BOM de ce client exigent l'approbation d'une seconde personne après la revue avant de pouvoir être exportés, téléchargés ou mis en paquet de livraison",
                ],
              ],
            },
            {
              type: 'note',
              text: "Un substitut est le composant vers lequel l'appariement se replie, à spécification similaire, lorsque la bibliothèque n'a pas de composant pour le PN (un candidat trouvé par appariement flou de PN, par paramètres, par repli sur palier ou par mots-clés descriptifs ; la table de vérité, les PN exacts et les alias exacts ne comptent pas). Chaque exécution d'appariement consigne les lignes dont le premier candidat est un substitut et leur voie d'origine : la file de revue affiche le nombre de lignes à substitut sous les lignes à traiter, le détail de l'exécution d'appariement a une section « Lignes à substitut », et l'atelier de revue marque ces lignes avec un filtre « Substituts ». Les appariements terminés avant la mise à niveau n'ont pas de marque par ligne ; relancez l'appariement et elle apparaît. Le motif écrit exigé pour confirmer un substitut n'est pas affecté. Le contrôle suit le réglage actuel du client : si le client passe en « Substituts à réviser en priorité » pendant que la page de l'atelier de revue est déjà ouverte, la confirmation suivante d'un substitut est refusée avec un message et la page actualise ses données ; confirmez à nouveau et le dialogue du motif s'ouvre d'abord.",
            },
          ],
        },
        {
          id: 'ug-detail',
          title: '2.3 Détail du BOM et revue manuelle',
          blocks: [
            {
              type: 'para',
              text: "La page de détail est la zone de travail principale. Le bandeau en haut résume tout le fichier : statut, client, nombre de lignes, taux d'appariement, lignes en attente de revue (cliquez dessus pour n'ouvrir que celles-ci) et version de règles qui a produit les résultats.",
            },
            {
              type: 'table',
              head: ['Onglet', 'Contenu', "Quand l'utiliser"],
              rows: [
                [
                  'Lignes brutes',
                  "Colonnes d'origine, statut des lignes et actions sur les lignes",
                  'Rejeter, mettre en attente, ignorer ou lier un composant manuellement',
                ],
                [
                  'Normalisé',
                  'Boîtier, couche et données normalisées de chaque ligne',
                  'Vérifier comment une description a été analysée',
                ],
                [
                  'Candidats',
                  'Candidats classés avec scores et motifs',
                  'Confirmer le candidat à retenir',
                ],
                [
                  'Revues',
                  'Décisions manuelles avec réviseur et heure',
                  'Qui a décidé quoi, et quand',
                ],
                [
                  'Chronologie',
                  "Événements de téléversement, d'analyse, d'appariement, de revue et d'export",
                  "Reconstituer l'histoire du BOM",
                ],
                ['Audit', "Entrées d'audit liées à ce BOM", 'Traçabilité'],
              ],
            },
            {
              type: 'table',
              head: ['Action', 'Effet'],
              rows: [
                ['Confirmer', 'Marque le candidat comme retenu ; la ligne passe à Confirmé'],
                ['Rejeter', 'Rejette tous les candidats de la ligne'],
                ['Mettre en attente', 'Remet la ligne en « À réviser »'],
                ['Ignorer', 'Exclut la ligne du résultat'],
                [
                  'Lier',
                  'Lie un composant à la main quand aucun candidat ne convient : le panneau intégré cherche par code, nom ou PN, ou accepte un code composant complet',
                ],
              ],
            },
            {
              type: 'para',
              text: "Les lignes sont paginées (100 par page). Le filtre de statut et la case mot-clé (numéro de ligne, repère ou PN) s'appliquent côté serveur, ils fonctionnent donc aussi sur des BOM de plusieurs milliers de lignes, et une vue filtrée peut être partagée sous forme de lien.",
            },
            {
              type: 'para',
              text: "Couche de pose : lorsque les lignes comportent une colonne de couche, une barre « Couche de pose » apparaît sous les onglets — « Tous », chaque couche et « Sans couche » avec leur nombre de lignes (comptées sur tout le fichier) — ainsi qu'un interrupteur « Grouper par couche ». Le numéro de couche se déduit de la formulation de cette colonne : Top ou un terme de face supérieure donne la couche 1, Bottom ou un terme de face inférieure la couche 2, un nombre est pris tel quel (jusqu'à quatre chiffres), et une ligne posée sur les deux faces compte dans les deux couches ; les cellules vides et les formulations non reconnues relèvent de « Sans couche ». Cliquez sur une couche pour n'en voir que les lignes (la barre d'adresse porte la couche, qui se combine avec le filtre de statut et le mot-clé). Avec « Grouper par couche », les lignes sont triées par couche et chaque groupe reçoit une ligne d'en-tête (la couche et son nombre de lignes, marquée « suite » quand elle continue le groupe de la page précédente). La colonne « Couche » de l'onglet « Normalisé » affiche le nom déduit ; le texte d'origine est dans l'infobulle. Pour n'exporter qu'une couche, choisissez-la dans « Portée de l’export » de la barre d'outils puis cliquez sur « Générer l'export » (même permission que l'export complet) : le fichier ne contient que les lignes de cette couche, se télécharge tout seul une fois prêt, porte la couche dans son nom (par exemple -Couche 1) et ne remplace pas le « Télécharger le résultat » complet. La page de comparaison se filtre aussi par couche (les six chiffres suivent la couche ; le report des décisions porte toujours sur tout le BOM). Les modèles d'export gagnent les sources de données « N° de couche » et « Couche ». Les BOM d'exemple du pack de données d'exemple n'ont pas de colonne de couche.",
            },
            {
              type: 'para',
              text: "Quand on arrive par un lien qui désigne une ligne — depuis l'onglet « Vérification des tables de vérité » de « Rapports et livraisons » ou depuis une simulation avant publication — la page s'ouvre sur celle qui contient la ligne et la met en évidence : une ligne qui a des candidats s'ouvre sur l'onglet « Candidats », une ligne sans candidat reste sur l'onglet « Lignes brutes ». La mise en évidence disparaît dès qu'on change de page ou qu'on filtre.",
            },
            {
              type: 'note',
              text: "Relancer l'appariement conserve les décisions manuelles : les lignes dont la liste de candidats n'a pas changé restent confirmées ou rejetées, et les liaisons manuelles ou les lignes ignorées sans candidats sont conservées elles aussi. Seules les lignes dont les candidats ont changé demandent une nouvelle revue. La réanalyse reconstruit les lignes depuis le fichier source ; les deux actions demandent d'abord une confirmation.",
            },
            {
              type: 'para',
              text: "Les candidats proposés pour chaque ligne sont décidés par un « profil d'appariement » (nombre de candidats, pondérations et seuils, commutateurs de stratégies, filtres de composants et fabricants préférés). La stratégie par défaut du système convient à la plupart des clients ; pour l'ajuster, ouvrez « Règles → Profils d'appariement » depuis la barre latérale et, avant d'enregistrer, choisissez un BOM et « Lancer l'essai » pour voir quelles lignes changeraient. Un profil peut être défini comme celui par défaut d'un client, et il peut aussi être choisi ponctuellement à côté de « Relancer l'appariement ».",
            },
            {
              type: 'para',
              text: "Comparaison de versions et report : quand un client envoie une nouvelle révision d'un BOM, inutile de réviser à nouveau tout le BOM. La page de comparaison a quatre entrées : « Comparaison BOM » dans le groupe Atelier de la barre latérale, le panneau « Comparaison BOM (diff façon Git) » de la vue d'ensemble, « Comparer les versions » dans la barre d'outils du détail du BOM et « Comparer les 2 dernières » sur la page de détail du projet. À l'ouverture, le panneau de départ liste les paires de versions déjà prêtes d'un même projet (cliquez sur « Afficher côte à côte ») ; vous pouvez aussi choisir la révision de référence (ancienne) et la révision cible (nouvelle) du même client dans les deux listes déroulantes du haut. Chaque ligne est classée Inchangé, Repères déplacés, Modifié, Ajouté ou Supprimé. Les lignes qui ont une décision dans l'ancienne révision, pas encore de décision dans la nouvelle et sont totalement inchangées sont marquées comme reportables ; « Reporter les décisions inchangées » applique les anciennes décisions aux lignes correspondantes de la nouvelle révision — les décisions s'ajoutent, les lignes qui ont déjà une décision dans la nouvelle révision ne sont jamais écrasées, et un composant confirmé dans l'ancienne révision qui n'est plus parmi les candidats est reporté comme liaison manuelle vers ce composant. Avec le report automatique coché au téléversement, cela se fait tout seul une fois l'appariement terminé. Un sous-BOM référencé par une ligne reportée de la référence est lui aussi reporté sur la même ligne de la cible (chaque référence est revérifiée au préalable, et une référence déjà posée sur la ligne cible n'est pas écrasée ; les lignes dont la référence n'a pas pu être reportée sont listées une par une avec la raison dans l'avis qui suit le report, et les décisions sont reportées tout de même). Les lignes modifiées et ajoutées demandent toujours une nouvelle revue ; le report demande l'autorisation « BOM : revue manuelle ».",
            },
            {
              type: 'para',
              text: "Côte à côte : la page de comparaison a trois vues, « Côte à côte » (par défaut), « Ligne par ligne » et « Par matériau ». « Côte à côte » aligne les deux révisions comme un diff Git, l'ancienne à gauche et la nouvelle à droite, chacune avec son numéro de ligne ; les cellules dont la valeur a changé sont teintées en rouge à gauche et en vert à droite, les lignes ajoutées n'apparaissent qu'à droite (marquées +) et les lignes supprimées qu'à gauche (marquées −). Cochez « Tous les champs » pour ajouter la référence client et la couche ; « Différences uniquement » et « Reportables » filtrent la liste comme avant, et chaque ligne inchangée ou aux repères déplacés a « Reporter cette ligne ». « Précédent » et « Suivant » au-dessus du tableau parcourent les différences ; le clavier fonctionne aussi : ↑↓ sélectionnent une ligne, c reprend la ligne en cours, Entrée ouvre sa page de revue ; un clic sur une ligne la sélectionne également. Dans une cellule modifiée, quand les deux valeurs sont proches, les mots qui ont changé sont marqués à part (barrés à gauche, en vert à droite).",
            },
            {
              type: 'para',
              text: "Usage par matériau entre les deux révisions : la vue « Par matériau » regroupe les lignes des deux révisions par matériau et montre quelle quantité de chaque matériau chaque révision utilise, sur quels repères, et quelles pièces ont été substituées ; chaque matériau est classé « Nouveau matériau », « Matériau supprimé », « Usage en hausse », « Usage en baisse », « Repères modifiés » ou « Inchangé ». Le matériau est celui choisi par la décision manuelle (marqué « Confirmé »), sinon le candidat apparié automatiquement (marqué « Apparié automatiquement ») ; les lignes sans aucun des deux sont regroupées par référence d'article, et les lignes de la nouvelle révision ayant la même référence rejoignent le matériau confirmé ailleurs dans l'ancienne révision ; les lignes dont tous les candidats ont été rejetés n'utilisent aucun matériau. Une paire de lignes dont le matériau diffère entre les deux révisions est enregistrée comme substitution. Avec la permission « BOM : export », « Exporter en Excel » génère le fichier en arrière-plan et le télécharge une fois prêt ; les trois feuilles (Résumé, Par matériau, Ligne par ligne) suivent la langue de l'interface.",
            },
            {
              type: 'para',
              text: "Comparaison de conversion : ouvrez « Comparaison de conversion » dans la barre d'outils de la page de détail du BOM pour voir le BOM d'origine et les matériaux convertis côte à côte — à gauche les lignes d'origine du fichier client, à droite les matériaux appariés dans votre bibliothèque, les cellules modifiées en surbrillance : on voit pour chaque pièce si elle a été substituée ou conservée. Chaque ligne a un statut : « À décider » a des candidats mais pas encore de décision ; « Aucune correspondance » n'a aucun candidat ; « Substitué » est une ligne où une pièce différente de l'original a été confirmée ; « Pièce d'origine conservée » est une ligne dont tous les candidats ont été rejetés, ou dont le matériau confirmé est la pièce d'origine ; « Ignoré » ; « En attente d'appariement » pour les lignes pas encore appariées. Sur une ligne à décider, « Accepter » confirme le matériau proposé et « Conserver l'origine » rejette tous les candidats, si bien que le BOM converti garde la référence du client ; « Ignorer » exclut la ligne de la conversion, et une ligne sans correspondance peut être liée à la main dans l'atelier de revue. Cochez plusieurs lignes pour appliquer « Accepter le premier candidat » ou « Conserver l'origine » en lot ; une décision erronée s'annule depuis la même ligne. « Uniquement les lignes avec pièce modifiée » est coché par défaut ; les filtres et la pagination passent par la barre d'adresse. Les décisions vont dans les enregistrements de revue, exactement comme dans l'atelier de revue ; décider demande l'autorisation « BOM : revue manuelle ». « Précédent » et « Suivant » se trouvent au-dessus du tableau ; une fois une ligne sélectionnée, un panneau suit en bas de la fenêtre avec tous les candidats de cette ligne : cliquez sur le bouton numéroté devant un candidat, ou appuyez sur la touche 1 à 9, pour confirmer ce candidat (pas seulement le premier) ; r garde la référence d'origine, i ignore et o annule, les mêmes touches que dans l'atelier de revue ; Espace coche la ligne en cours ; après chaque décision, la sélection passe à la ligne suivante non décidée. La description à gauche face au nom du matériau à droite, et les références fabricant à gauche et à droite, sont marquées mot par mot de la même façon.",
            },
            {
              type: 'para',
              text: "Comparer deux fichiers téléversés : passez à « Charger deux fichiers » en haut de la page de comparaison, choisissez l'ancien fichier à gauche et le nouveau à droite (Excel, .xlsx ou .xlsm) et cliquez sur « Valider et comparer ». Chaque fichier est d'abord vérifié : il doit avoir une colonne des repères et, au choix, une colonne de description ou de référence d'article du fabricant, pour être reconnu comme BOM et analysé en lignes de données ; un fichier qui n'est pas un BOM, n'a aucune ligne de données ou ne peut pas être ouvert est signalé avec son côté. Les différences s'affichent dans la même vue côte à côte, et chaque différence (repères déplacés, modifiée, ajoutée, supprimée) se décide avec « Garder à gauche » ou « Prendre à droite » ; « Garder à gauche pour tous les cas à décider » et « Prendre à droite pour tous les cas à décider » traitent le reste d'un coup. Une fois toutes les différences décidées, « Exporter le résultat fusionné » télécharge un fichier Excel dont la première feuille est le BOM fusionné (chaque ligne marquée inchangée, prendre à droite ou garder à gauche, avec les numéros de ligne des deux fichiers) et dont la deuxième liste les différences. Les fichiers ne sont analysés que pour cette requête ; un enregistrement de comparaison est créé avec la première décision et les deux fichiers ne sont stockés qu'à ce moment-là (aucune tâche n'est créée), voir 2.11. Comparer demande l'autorisation « BOM : téléverser et convertir », exporter aussi « BOM : export ». « Précédent » et « Suivant » se trouvent au-dessus du tableau ; le clavier est plus rapide : ↑↓ sélectionnent une ligne, 1 garde le côté gauche et 2 prend le côté droit ; après chaque décision, la sélection passe à la suivante non décidée.",
            },
            {
              type: 'table',
              head: [
                'Bandeau de cycle de vie (en haut de la page de détail)',
                'Ce que ça fait',
                'Autorisation requise',
              ],
              rows: [
                [
                  'Étape',
                  "Déduite automatiquement du statut d'analyse, de revue, d'approbation à quatre yeux et de livraison / archivage : Conversion en cours → Revue en attente → En revue → Approbation en attente → Prêt à livrer → Livré → Archivé",
                  '—',
                ],
                [
                  'Marquer comme livré / Rouvrir la livraison',
                  "Disponible une fois toutes les lignes révisées et, quand le client l'exige, l'approbation passée ; un BOM livré est verrouillé en lecture seule, et la réouverture demande un motif",
                  'BOM : cycle de vie et gel',
                ],
                [
                  'Geler / Dégeler',
                  "Pendant le gel, revue, report, triage, approbation, commentaires, relance d'appariement et réanalyse sont tous en pause, tandis que la consultation et l'export restent disponibles",
                  'BOM : cycle de vie et gel',
                ],
                [
                  'Archiver / Désarchiver',
                  "Un BOM archivé quitte les files d'attente de revue et d'approbation et reste en lecture seule ; la désarchivation restaure l'étape active",
                  'BOM : cycle de vie et gel',
                ],
                [
                  'Scinder des lignes',
                  "Cochez des lignes sur l'onglet « Lignes brutes », donnez au nouveau BOM un code de version, et scindez-les en un nouveau BOM ; les lignes, candidats, décisions et approbations du BOM source restent intacts",
                  'BOM : téléverser et convertir',
                ],
                [
                  'Fusionner des BOM',
                  "« Fusionner des BOM » dans la barre d'outils combine 2 à 20 BOM d'un même client en un nouveau BOM, garde l'origine de chaque ligne dans l'ordre choisi et peut déclencher l'appariement ; les BOM fusionnés ou scindés ne peuvent pas être réanalysés depuis un fichier source",
                  'BOM : téléverser et convertir',
                ],
              ],
            },
            {
              type: 'note',
              text: "Chaque transition et chaque gel / dégel ajoute un enregistrement de transition en lecture seule, visible sous « Historique des transitions » dans le bandeau de cycle de vie et sur l'onglet « Chronologie ». Un BOM livré ou gelé peut toujours être exporté et mis en paquet de livraison — ce qui est verrouillé, ce sont les opérations d'écriture qui changent le résultat.",
            },
          ],
        },
        {
          id: 'ug-export',
          title: '2.4 Export',
          blocks: [
            {
              type: 'para',
              text: "« Export » crée en arrière-plan un fichier BOM converti à partir de la dernière exécution d'appariement et des décisions de revue actuelles. Exportez à nouveau après avoir changé des décisions ; les fichiers d'export antérieurs sont conservés. Les noms de feuilles, les en-têtes de colonnes et les valeurs générées (statut de ligne, niveau de confiance, motif de non-appariement, source du candidat, résultat de la revue manuelle et résumé du motif d'appariement) sont écrits dans la langue d'export : par défaut la langue de l'interface, ou l'une des six langues choisie dans la liste « Langue d'export » de la boîte de dialogue d'export.",
            },
            {
              type: 'steps',
              items: [
                "Une fois la revue terminée, cliquez sur « Export » dans la barre d'outils de la page de détail ; la tâche d'export entre dans la file d'attente en arrière-plan.",
                "Une fois terminé, la barre d'outils propose le téléchargement du xlsx.",
                "L'export est aussi consigné dans la chronologie et le journal d'audit, si bien que chaque fichier exporté peut être rattaché à la personne qui l'a déclenché.",
              ],
            },
            {
              type: 'para',
              text: "Le classeur a deux feuilles : le BOM converti et les résultats de la revue manuelle (statut de ligne, composant confirmé, provenance d'un candidat ou d'une liaison manuelle, réviseur, heure et note de chaque ligne). Tant que des lignes restent à traiter, l'export est un brouillon : le pied de page indique combien de lignes restent à traiter et le bouton de téléchargement porte une marque de brouillon. Pour le résultat complet à remettre à un client, voir « Paquets de livraison, rapports et rapports planifiés » ci-dessous.",
            },
            {
              type: 'para',
              text: "Les colonnes internes sont masquées par défaut (depuis le 2026-12-19) : les six colonnes internes de la disposition traditionnelle à 30 colonnes (nom du client, paramètres de performance normalisés, colonne PN du fabricant, code composant, nom du composant (deuxième feuille), marque/spécification) sont masquées dans l'export. Ce sont des colonnes Excel masquées, pas des suppressions : les données restent dans le fichier, et on peut les afficher en sélectionnant les colonnes voisines dans Excel ou en développant les boutons de plan au-dessus des colonnes. La colonne du code composant porte le code AB de la bibliothèque de composants. Le panneau d'export gagne une case à cocher pour afficher les colonnes internes, décochée par défaut ; une fois cochée, les six colonnes apparaissent normalement, et l'export par couche de la portée d'export suit le même interrupteur. La feuille des résultats de la revue manuelle n'est pas concernée et affiche toujours toutes les colonnes ; dans les modèles d'export, chaque colonne a aussi un interrupteur masquer-cette-colonne, et une colonne dont la source de données est une source interne est masquée par défaut à sa création.",
            },
            {
              type: 'note',
              text: "Deux autres colonnes de la disposition traditionnelle à 30 colonnes portent des données de la bibliothèque de composants : la colonne du coût total écrit la valeur d'origine de la bibliothèque (elle écrivait auparavant le rang du candidat, c'est corrigé), et la colonne du code de frais de transformation lit le champ code de frais de transformation du composant (voir la section « Coût et transformation » sous Recherche de composants dans ce guide). Après une mise à niveau et avant que le remplissage des composants existants ait tourné, ces deux colonnes retombent sur le JSON de paramètres pour les lignes pas encore ventilées (l'ancien comportement) et lisent ensuite les nouveaux champs ; la colonne du coût total écrit toujours la valeur d'origine, jamais le coût total nouvellement calculé.",
            },
            {
              type: 'note',
              text: "Les téléchargements sont audités au même titre que les téléversements et les revues. Quand le client exige une approbation avant livraison, l'export et le téléchargement restent bloqués jusqu'à ce que l'approbation soit passée.",
            },
          ],
        },
        {
          id: 'ug-queue',
          title: '2.5 File de revue',
          blocks: [
            {
              type: 'para',
              text: "Chaque BOM dont la conversion est terminée attend la revue manuelle dans la file de revue ; une ligne, un BOM. La file répond à trois questions : laquelle d'abord, à qui incombe-t-elle, et reste-t-il du temps.",
            },
            {
              type: 'table',
              head: ['Terme', 'Signification'],
              rows: [
                [
                  'Lignes à traiter',
                  'Les lignes « Apparié » (des candidats existent, pas encore de décision) ou « À réviser » (aucun candidat, lier un composant à la main)',
                ],
                ['À traiter', 'Au moins une ligne à traiter subsiste'],
                [
                  'Terminé',
                  "Consigné automatiquement dès que la dernière ligne à traiter reçoit une décision ; il n'y a pas de bouton « Terminer »",
                ],
                ['En retard', "À traiter, et l'échéance est passée (affichée en rouge)"],
                ['Pas de date limite', 'Aucune échéance définie'],
              ],
            },
            {
              type: 'steps',
              items: [
                "Triage : définissez la priorité (Normal / Élevée / Urgent), l'échéance et le projet ; plus un BOM est urgent, plus il figure haut.",
                "Prise en charge ou affectation : cliquez sur « Prendre en charge » pour prendre un BOM vous-même, ou « Affecter » pour le confier à quelqu'un d'autre — uniquement à un compte actif capable de réviser manuellement et d'accéder à ce client.",
                'Cliquez sur « Ouvrir » pour confirmer les lignes une à une sur la page de détail du BOM, ou utilisez « Confirmer tous les premiers candidats ».',
                'Dès que la dernière ligne à traiter reçoit une décision, le BOM quitte tout seul la liste à traiter.',
              ],
            },
            {
              type: 'note',
              text: "Le responsable peut « Libérer » un BOM vers la file ; les ingénieurs composants peuvent libérer la prise en charge de n'importe qui, mais seulement après une confirmation — le travail de l'autre personne retourne brusquement dans la file.",
            },
            {
              type: 'para',
              text: "Les cartes de chiffres en haut donnent la situation d'ensemble (à traiter, en retard, non pris en charge, mes éléments à traiter, échéance sous 24 h, terminés sur les 7 derniers jours) ; « Charge de travail » récapitule les BOM à traiter par responsable, et cliquer sur un nom ne montre que les siens. Les filtres vivent dans l'URL et peuvent être mis en favori.",
            },
            {
              type: 'para',
              text: "Lors du téléversement d'un BOM, vous pouvez renseigner la priorité de revue, l'échéance de revue et le projet, et le BOM rejoint la file avec ces réglages dès que la conversion est terminée. Quand le client a un délai de revue (dans le formulaire client du back-office), un BOM téléversé sans échéance en reçoit une automatiquement d'après ce délai une fois l'appariement terminé.",
            },
            {
              type: 'note',
              text: "Nul besoin de surveiller les échéances : le responsable est rappelé 24 heures avant l'échéance, puis une fois qu'elle est passée — voir la section suivante « Notifications et rappels ».",
            },
          ],
        },
        {
          id: 'ug-notifications',
          title: '2.6 Notifications et rappels',
          blocks: [
            {
              type: 'para',
              text: "La cloche dans l'en-tête de page est l'entrée des notifications : elle affiche le nombre d'éléments non lus, ouvre les rappels les plus récents, et cliquer sur l'une la marque comme lue et ouvre le BOM concerné. « Voir toutes les notifications » ouvre la page des notifications avec les onglets « Toutes » et « Non lues », où les éléments peuvent être marqués lus un par un ou tous d'un coup. Les notifications sont personnelles : vous ne voyez que les vôtres.",
            },
            {
              type: 'table',
              head: ['Notification', 'Envoyée quand', 'Envoyée à qui', 'E-mail'],
              rows: [
                [
                  'Revue vous étant assignée',
                  "Quelqu'un d'autre vous affecte un BOM (le prendre en charge vous-même ou vous l'affecter ne compte pas)",
                  'Le responsable',
                  'Oui',
                ],
                [
                  'Revue libérée',
                  "Quelqu'un renvoie dans la file un BOM que vous aviez pris en charge",
                  "L'ancien responsable",
                  'Non',
                ],
                [
                  'Revue arrivant à échéance',
                  "Une fois, dans les 24 heures avant l'échéance",
                  "Le responsable ; les personnes qui tiennent la file quand il n'y a pas de responsable",
                  'Non',
                ],
                [
                  'Revue en retard',
                  "Le premier contrôle après l'échéance, puis une fois par jour",
                  'Comme ci-dessus',
                  'Oui',
                ],
                [
                  'Nouveau commentaire de ligne',
                  "Quelqu'un écrit un commentaire (note interne ou question) sous une ligne d'un BOM ; les vôtres ne comptent pas",
                  'Le responsable du BOM',
                  'Non',
                ],
                [
                  'Vous avez été mentionné dans un commentaire',
                  "Quelqu'un vous coche sous « Mention » en rédigeant un commentaire",
                  'La personne mentionnée',
                  'Oui',
                ],
                [
                  'Un BOM attend votre approbation',
                  'Un BOM exigeant une approbation avant livraison a terminé sa revue et une approbation a été demandée',
                  'Les approbateurs habilités',
                  'Oui',
                ],
                [
                  'Approbation accordée / rejetée',
                  "Une seconde personne a traité votre demande d'approbation (un rejet comporte un motif)",
                  'Le demandeur et le responsable du BOM',
                  'Rejet seulement',
                ],
                [
                  "Demande de modification de composant en attente d'approbation",
                  "Quelqu'un a soumis une demande de modification de composant (créer, mettre à jour, rendre obsolète un composant, ou fusionner un doublon)",
                  'Les comptes actifs détenant « Composants : modification », hormis le demandeur',
                  'Oui',
                ],
                [
                  'Demande de modification de composant approuvée / rejetée',
                  "Quelqu'un d'autre a traité une demande de modification de composant que vous avez soumise (un rejet comporte un motif)",
                  'Le demandeur',
                  'Rejet seulement',
                ],
                [
                  'Conversion BOM terminée / en échec',
                  "Téléversement, analyse et appariement automatique terminés, ou l'import ou l'appariement a échoué (avec l'erreur)",
                  'Le compte qui a déclenché le téléversement',
                  'Non',
                ],
                [
                  'Export du BOM terminé',
                  'Un export asynchrone a produit le fichier de résultats',
                  "Le compte qui a déclenché l'export",
                  'Non',
                ],
                [
                  'Nouveau BOM en attente de revue',
                  'Un BOM nouvellement importé a terminé son appariement et a des lignes à traiter',
                  "Les réviseurs détenant l'autorisation de prise en charge ou de triage dans la portée client",
                  'Non',
                ],
                [
                  'Synchronisation automatique terminée / une cible en échec',
                  'La synchronisation automatique après conversion a poussé les résultats vers toutes les cibles externes, ou certaines connexions ont échoué (avec le motif)',
                  'La personne qui a activé « Synchronisation automatique après conversion »',
                  'Non',
                ],
                [
                  'Quota de clé API presque / entièrement utilisé',
                  "Une clé dotée d'un quota quotidien de conversions a atteint aujourd'hui le seuil d'alerte (80 % et 100 % par défaut) ; chaque seuil rappelle une fois par jour",
                  'Le compte auquel la clé est liée',
                  'Oui',
                ],
              ],
            },
            {
              type: 'note',
              text: "Une tâche en arrière-plan vérifie une fois par heure. Un BOM sans échéance ne fait jamais l'objet d'un rappel — triagez-en un, définissez un délai de revue sur le client, ou définissez un délai de revue par défaut dans les paramètres système. Changer l'échéance dans le triage remet les rappels à zéro.",
            },
            {
              type: 'para',
              text: "La page des notifications se filtre par catégorie (Tâches / Revue / Approbation / Rappels / API ouverte), et son haut affiche le fournisseur actuel des canaux e-mail, SMS et messagerie instantanée (WeCom / DingTalk / Feishu). Les personnes ayant accès au back-office peuvent envoyer un test de messagerie instantanée pour vérifier le canal ; quand le canal n'est pas entièrement configuré, le test ne part pas et la ligne sous le bouton indique ce qui manque. Le courrier n'est envoyé que pour les types marqués « Oui » ci-dessus : sans configuration SMTP il est silencieusement omis, et la notification dans l'application arrive quand même. Le courrier est écrit dans la langue de notification de votre compte (choisie sur la page « Sécurité du compte » ; le chinois si rien n'est choisi) et ne suit pas la langue de l'interface de l'en-tête. Les messages poussés vers les bots de groupe vont à un seul groupe et ne peuvent pas être répartis par personne : une poussée par langue parmi les personnes notifiées. Les notifications de demande de modification de composant ouvrent cette demande sur la page de gouvernance des données composants. Les notifications sont des rappels, pas des preuves — savoir qui a affecté quel BOM à qui et quand relève du journal d'audit.",
            },
          ],
        },
        {
          id: 'ug-review-workbench',
          title: '2.7 Atelier de revue',
          blocks: [
            {
              type: 'para',
              text: "La file de revue aligne les BOM ; l'atelier de revue est l'endroit où l'on décide. Ouvrez un BOM (« Ouvrir » dans la file, ou « Atelier de revue → » sur la page de détail du BOM) : les lignes à gauche, les candidats, l'historique et les champs de la ligne sélectionnée à droite, si bien qu'un BOM entier se traite sans quitter le clavier.",
            },
            {
              type: 'table',
              head: ['Touche', 'Ce que ça fait'],
              rows: [
                ['↑ ↓', 'Sélectionner la ligne précédente ou suivante'],
                ['1 – 9', 'Confirmer le nième candidat comme décision pour cette ligne'],
                [
                  'B',
                  'Liaison manuelle : le focus va à la zone de recherche ; tapez et appuyez sur Entrée',
                ],
                ['R / P / I', 'Rejeter / mettre en attente / ignorer'],
                ['O', 'Rouvrir : une ligne qui a une décision retourne à traiter'],
                [
                  'C',
                  'Écrire un commentaire : le focus va à la zone de commentaire ; Ctrl + Entrée publie',
                ],
                ['Espace', 'Cocher ou décocher la ligne courante'],
                ['? / Esc', 'Aide des raccourcis / fermer le panneau'],
              ],
            },
            {
              type: 'para',
              text: "Après le traitement d'une ligne, la sélection passe à la suivante ; en cas d'échec elle reste en place, et le panneau de liaison reste ouvert pour permettre de corriger la saisie. Avec plusieurs lignes cochées, une même décision peut s'appliquer à toutes - confirmer le premier candidat / rejeter / mettre en attente / ignorer / rouvrir - après une confirmation indiquant combien de lignes sont concernées. « Annuler ce lot » en bas de page ajoute « Rouvrir » à ces lignes ; rien n'est supprimé.",
            },
            {
              type: 'note',
              text: "Rouvrir est la sixième sorte de décision : la ligne retourne à traiter, les marques de confirmation de ses candidats sont effacées, et une relance ne reporte plus la conclusion antérieure. Le classeur exporté a une feuille de plus, « Résultats de la revue manuelle » ; tant que des lignes restent à traiter, l'export est un brouillon.",
            },
            {
              type: 'para',
              text: "Pour adapter les colonnes et feuilles exportées à des clients précis ou à des systèmes ERP / MES, ouvrez « Règles → Modèles d'export » depuis la barre latérale pour accéder au concepteur visuel (3 préréglages prêts à l'emploi, 40 sources de champs (N° de couche et Couche ont été ajoutées en v2.22.0), valeurs de repli et expressions de modèle, filtres de statut de ligne, variables de nom de fichier et aperçu en direct sur de vrais BOM). Une fois enregistré, choisissez un modèle à côté de « Générer l'export » sur la page de détail du BOM ou dans l'atelier de revue ; sans modèle, la disposition par défaut à 30 colonnes est conservée.",
            },
            {
              type: 'para',
              text: "Chaque ligne peut porter des commentaires, en deux sortes : les notes internes ne sont visibles que des comptes détenant l'autorisation « Revue : notes internes » ; une « question au client » est visible de tous dans la portée du client. Un commentaire peut répondre à un commentaire antérieur, et l'on peut cocher des personnes sous « Mention » — les comptes mentionnés reçoivent une notification dans l'application et, si l'e-mail est configuré, un e-mail renvoyant directement à cette ligne ; le responsable du BOM est notifié de chaque commentaire écrit par quelqu'un d'autre. Une question peut être marquée comme résolue (« Marquer comme résolu ») ; les notes internes n'ont pas d'état résolu.",
            },
            {
              type: 'note',
              text: "Les commentaires ne font que s'ajouter : une fois publiés, on ne peut ni les modifier ni les supprimer — si quelque chose ne va pas, ajoutez un autre commentaire. Une ligne qui a des commentaires ne peut pas être supprimée, et un import ne peut pas être annulé tant que les lignes qu'il a créées ont des commentaires.",
            },
            {
              type: 'para',
              text: "Quand le client exige une attention particulière pour les substituts, confirmer un substitut (un candidat trouvé par appariement flou de PN, par paramètres, par repli sur palier ou par mots-clés descriptifs) demande d'abord ce que vous avez vérifié : impossible de confirmer sans motif, et le motif est conservé dans l'enregistrement de revue de la ligne. La liste des lignes de l'atelier de revue marque les lignes dont le premier candidat est un substitut et propose un filtre « Substituts » ; le dialogue du « Confirmer le premier candidat » en lot comporte un champ pour le motif, et sans motif les lignes à substitut restent en l'état et la page indique combien ; le « Confirmer tous les premiers candidats » en un clic les laisse également. Quand le client autorise les substituts, la confirmation se fait comme d'habitude.",
            },
            {
              type: 'para',
              text: "Les lignes dont le premier candidat est à égalité (un autre candidat a le même score mais une spécification différente, par exemple une résistance à 1 % et une à 5 %) ne sont pas décidées à votre place : chaque candidat du groupe à égalité perd un niveau de confiance et la mention « à égalité » apparaît dans ses preuves ; la liste des lignes les marque « À égalité » et la vue « À égalité » les regroupe ; une ligne sélectionnée, un petit tableau au-dessus des candidats indique les paramètres sur lesquels ils diffèrent, et vous confirmez celui que vous choisissez comme d'habitude. Les boîtiers sont comparés par clé : des graphies qui ne diffèrent que par la casse ou par des tirets et autres séparateurs sont le même boîtier et n'apparaissent pas dans le tableau ; lorsque les boîtiers diffèrent réellement, le tableau les montre sans ces différences de graphie. Le détail de l'exécution d'appariement indique le nombre de premiers candidats à égalité et les marque ligne par ligne. « Confirmer le premier candidat » et « Confirmer tous les premiers candidats » laissent ces lignes de côté, et la page indique combien il en reste avec un lien vers la vue « À égalité ». Les appariements terminés avant la mise à niveau n'ont pas cette information ; relancez l'appariement pour l'obtenir.",
            },
            {
              type: 'para',
              text: "Quand un client a activé « Approbation par une seconde personne avant livraison » dans le back-office, une barre d'approbation à quatre yeux apparaît en haut de l'atelier de revue et de la page de détail du BOM : une fois la revue terminée, une personne détenant « BOM : revue manuelle » clique sur « Demander une approbation » pour notifier tous les approbateurs habilités (compte actif détenant « Revue : approbation à quatre yeux » dans la portée client, ni le demandeur ni quiconque a révisé une ligne de ce BOM). La génération d'export et le téléchargement du résultat converti restent bloqués jusqu'à l'approbation ; rejeter exige un motif et permet de redemander ; tout changement de décision ultérieur (ligne unique, lot, annulation, réouverture ou relance d'appariement) invalide automatiquement l'approbation.",
            },
          ],
        },
        {
          id: 'ug-quotations',
          title: '2.8 Devis (coût et chiffrage)',
          blocks: [
            {
              type: 'para',
              text: "Une fois que chaque ligne correspond à un composant, cliquez sur « Créer un devis » sur la page de détail du BOM : il chiffre chaque ligne d'après les tables de prix et les taux de change, ajoute la majoration et les taxes du client d'après le profil de devis, et totalise le coût des composants, la marge et les économies potentielles. Un BOM n'a qu'un brouillon à la fois ; après émission ou acceptation, vous pouvez créer un nouveau brouillon.",
            },
            {
              type: 'table',
              head: ["À préparer d'abord", 'Où le maintenir', "Ce que c'est"],
              rows: [
                [
                  'Tables de prix et entrées de prix',
                  'Back-office, « Coûts et devis »',
                  "Prix fournisseurs (coût d'achat) ou prix clients convenus ; une devise, une période de validité. Seules les tables actives dans leur période comptent ; les entrées peuvent porter des paliers et une quantité minimum de commande",
                ],
                [
                  'Taux de change',
                  'Barre latérale, « Taux de change »',
                  "La valeur d'une unité de devise étrangère en yuans, par date ; le devis utilise le taux le plus récent à la date du taux ou avant",
                ],
                [
                  'Profil de devis',
                  'Back-office, « Profil de devis »',
                  "Par client : devise, majoration, taux de taxe, validité en jours, incoterm, conditions de paiement, table de prix convenue. Valeurs par défaut si rien n'est enregistré (CNY, 15 %, 13 %, 30 jours)",
                ],
              ],
            },
            {
              type: 'para',
              text: "Quand il y a beaucoup de données de prix, importez-les en lot : dans la barre d'import de données au-dessus de la liste « Tâches d'import » du back-office, choisissez « Données de prix Excel », cliquez sur « Télécharger le modèle » et remplissez-le (trois feuilles - tables de prix, entrées de prix, taux de change ; seulement les feuilles nécessaires ; un composant réparti sur plusieurs lignes est un prix par paliers), puis choisissez le fichier et cliquez sur « Importer ». C'est de la création seule, jamais de modification : les tables de prix, entrées et taux qui existent déjà sont ignorés et listés dans le résultat ; la tâche affiche un tableau avec les compteurs créés / ignorés / invalides par feuille et, dessous, la raison de chaque ligne non importée. Cela demande les deux autorisations « Import de données » et « Prix : modification ».",
            },
            {
              type: 'table',
              head: ['Résultat du chiffrage', 'Signification', 'Quoi faire'],
              rows: [
                ['Chiffré', 'Un prix fournisseur a été trouvé ; vendu avec majoration', '—'],
                ['Prix client', 'Vendu au prix convenu, sans majoration', '—'],
                [
                  'Prix manquant',
                  'Pas de prix valable pour le composant à la date du taux',
                  'Ajoutez une entrée de prix dans le back-office, puis « Recalculer les prix »',
                ],
                [
                  'Non apparié',
                  "La ligne n'a ni composant confirmé ni candidat",
                  'Terminez la revue, puis « Recalculer les prix »',
                ],
              ],
            },
            {
              type: 'para',
              text: "On peut recalculer les prix d'un brouillon (tout le devis est recalculé d'après les prix et taux actuels). L'émission exige deux choses : plus aucune ligne appariée ou non appariée, et une confirmation explicite « émettre avec des lignes sans prix » quand des lignes n'ont pas de prix. La validité est calculée d'après les conditions du client au moment de l'émission. Un devis émis peut être accepté, rejeté ou annulé ; après l'émission, les lignes ne changent plus.",
            },
            {
              type: 'para',
              text: "Le panneau « Chiffrage en lot » au-dessus de la liste montre les BOM chiffrables (appariement terminé, pas encore de brouillon) : cochez-en quelques-uns et cliquez sur « Chiffrer maintenant » ; les devis sont créés en arrière-plan, la progression et les résultats s'actualisent dans le panneau, jusqu'à 200 par exécution. La page de détail exporte trois fichiers : la « version interne » (avec coût, marge et suggestions d'économies) et la « version client » (prix de vente seulement) en Excel, et la version client en PDF — celle qu'on envoie au client, avec le même contenu que la version client Excel ; les nombres et les dates suivent la langue d'export. Chaque export est conservé, avec sa version et son format, et chacun peut être téléchargé.",
            },
            {
              type: 'para',
              text: "Chaque calcul d'un devis (sa création et chaque « Recalculer les prix ») laisse un historique de calcul. L'onglet « Historique des calculs » de la page de détail liste chaque calcul ; choisissez-en deux pour les comparer ligne à ligne : quelles lignes ont changé de prix unitaire, de coût, de montant, de quantité, de matériau, de source de prix ou de résultat, quelles lignes ont été ajoutées ou retirées, et de combien les totaux ont bougé ; « Exporter les écarts » produit le classeur Excel interne. Un devis créé avant cette fonctionnalité n'a d'historique qu'après un recalcul ; les anciens devis déjà émis n'en ont pas.",
            },
            {
              type: 'para',
              text: "Lorsqu’une carte en utilise une autre (par exemple une ligne de la nomenclature de l’ensemble qui dit « alimentation assemblée »), référencez cette ligne à la nomenclature de l’autre carte dans la barre « Sous-BOM » sous le titre de la page de détail de la nomenclature (autorisation « Données : maintenance » requise) : choisissez une ligne, choisissez une sous-BOM et cliquez sur « Référencer ». Chaque liste déroulante a une zone de recherche devant elle : sans mot-clé elle liste les lignes de la page en cours et les sous-BOM chargées le plus récemment ; avec un mot-clé elle cherche dans toutes les lignes de ce BOM (numéro de ligne, repère, PN, description) ou dans tous les BOM du même client (libellé de version, projet) et affiche au plus les 50 premiers résultats. Seules les nomenclatures du même client peuvent être référencées, les cycles sont refusés et l’imbrication est limitée à 10 niveaux ; les nomenclatures gelées, livrées ou archivées ne peuvent pas être modifiées. Dans le devis, les lignes de tous les niveaux sont listées parent d’abord, et le coût d’une ligne de sous-ensemble est remonté niveau par niveau à partir des lignes de sa sous-BOM (les lignes d’une sous-BOM choisissent leur palier de prix selon la quantité totale, et la majoration n’est appliquée qu’une fois) ; « Premier niveau uniquement » replie les niveaux inférieurs. Une sous-BOM doit avoir terminé son appariement avant de pouvoir être chiffrée. La version client (Excel et PDF) ne liste que le premier niveau ; l’Excel de la version interne liste tous les niveaux.",
            },
            {
              type: 'para',
              text: "« Réanalyser » crée une nouvelle nomenclature et laisse l’originale inchangée ; les références des lignes sont reportées sur la même ligne (même feuille, même numéro de ligne) de la nouvelle nomenclature, après un nouveau contrôle selon les mêmes règles. Une référence qui ne peut pas être reportée (par exemple parce que la ligne manque dans la nouvelle nomenclature, ou parce qu’elle ne peut pas être rattachée à une seule ligne de celle-ci) est listée avec la raison dans la rubrique « Références de sous-BOM » de la page de détail de la tâche d’import, et il faut la définir à nouveau sur la nouvelle nomenclature si elle est toujours nécessaire. Lors d’un import de nouvelle version avec reprise des décisions, seules les décisions de relecture sont reprises, pas les références.",
            },
            {
              type: 'para',
              text: "Un devis embarque aussi les frais de traitement et la revue DFM (ils exigent une bibliothèque de frais active, voir la section 2.9) : le tableau des lignes gagne une colonne « Frais (unitaire) » — la bibliothèque active la résout pour chaque ligne à partir du composant confirmé (mappage manuel prioritaire, surcoût inclus) ; les lignes qu'elle ne peut pas résoudre affichent « Sans règle », et une note sous le tableau en donne le nombre. Les totaux gagnent les lignes « Frais de traitement » et « Ajustements DFM », et sous les lignes un bloc « Revue de fabricabilité » groupe les contrôles touchés par risque avec leurs messages, leurs lignes, leurs quantités, leurs ajustements unitaires et leurs sous-totaux, surmonté de la version de la bibliothèque utilisée. Les exports suivent : l'Excel interne gagne quatre colonnes (frais et ajustement, unitaire et étendu) et deux lignes de totaux plus une feuille « Revue DFM » ; l'Excel client gagne une colonne « Frais (unitaire) » et une feuille « Notes de fabricabilité » (titres et messages des contrôles seulement, sans les chiffres de coûts internes) ; le PDF client gagne la colonne de frais. Les devis créés avant ces ajouts s'ouvrent et s'exportent comme avant : les cellules de frais montrent « — », et le bloc comme la feuille de revue sont absents.",
            },
            {
              type: 'note',
              text: "Un devis porte coût et marge : l'autorisation « Devis : consultation » est nécessaire pour le voir, et la création et l'émission ont chacune leur propre autorisation. Le chiffrage en lot et l'export s'appuient sur le Worker en arrière-plan — si seule l'application tourne, le panneau reste à « Traitement ». Dès qu'un BOM a un devis, l'import d'où il vient ne peut plus être annulé.",
            },
          ],
        },
        {
          id: 'ug-fee-library',
          title: '2.9 Bibliothèque de frais de traitement et revue DFM',
          blocks: [
            {
              type: 'para',
              text: "La page « Frais de traitement » du groupe coûts de la barre latérale entretient les règles de frais de traitement. Chaque version stocke une table de frais de base (frais unitaires par procédé et famille de boîtier), des contrôles de fabricabilité (chacun avec un niveau de risque, un message et un ajustement unitaire), des références publiques et un surcoût uniforme. Le devis résout un frais unitaire pour chaque ligne d'après la version active (mappage manuel prioritaire, surcoût inclus) et passe en revue tout le BOM au regard des contrôles de cette version ; les ajustements s'ajoutent ligne par ligne dans le devis. Sans version active, les devis se calculent comme avant, simplement sans les frais de traitement ni l'ajustement DFM.",
            },
            {
              type: 'table',
              head: ['Statut', 'Signification', 'Ce qu’on peut faire'],
              rows: [
                ['Brouillon', 'Une copie d’une version, pas encore publiée', 'Remplacer les frais de base et les contrôles en bloc, appliquer un surcoût uniforme ; publier quand c’est prêt'],
                ['Active', 'La version qu’utilisent actuellement les devis et la revue DFM (une seule à la fois)', 'Lecture seule. Copiez-la en brouillon pour la modifier'],
                ['Archivée', 'Une version remplacée par une plus récente', 'Lecture seule, conservée pour la traçabilité'],
              ],
            },
            {
              type: 'para',
              text: "Les modifications suivent « copier en brouillon → modifier → publier » : le bouton « Nouveau brouillon depuis la version active » au-dessus de la liste, ou « Copier en brouillon » sur n'importe quelle version. Un brouillon s'édite en bloc — frais de base, contrôles et note de version — et « Surcoût uniforme » ajoute un montant unitaire fixe par-dessus les frais de base (le motif est obligatoire et conservé dans la note). « Publier » demande confirmation : après publication, cette version ne peut plus être modifiée, elle devient la version active et la précédente est archivée automatiquement. Le garde-fou : au moins une règle de base. Il n'y a pas d'action « retirer » séparée — la seule façon pour une version active de descendre est de publier une nouvelle version, ce qui archive l'ancienne ; pour retirer un élément, supprimez-le d'un brouillon et publiez.",
            },
            {
              type: 'para',
              text: "L'onglet « Correspondances de codes » relie les « codes de frais » du classeur aux règles de frais de base : enregistrez les codes vus (idempotent ; ceux déjà enregistrés sont ignorés), puis mappez chacun à une règle des frais de base de la version active, ou choisissez « Confirmé sans correspondance ». Un code mappé est tarifé selon sa règle, un code non mappé est résolu automatiquement par procédé et famille de boîtier, et un « confirmé sans correspondance » n'est jamais résolu automatiquement. Après avoir changé des correspondances, rechiffrez un devis pour qu'il les prenne en compte.",
            },
            {
              type: 'note',
              text: "Les montants des frais de traitement et les contrôles sont des données de coûts : les voir demande l'autorisation « Frais de traitement : consultation », et les brouillons, la publication et les correspondances demandent « Frais de traitement : modification ». Parmi les rôles prédéfinis, les administrateurs et les ingénieurs détiennent les deux, les auditeurs en lecture seule détiennent la consultation seulement, et les utilisateurs ordinaires aucune (ils n'ont pas non plus d'entrée dans la barre latérale). seed:demo génère pour la bibliothèque de démonstration une version active « base + 0,30 CNY par pièce » ; les montants sont des ordres de grandeur choisis par les développeurs, pas de vrais chiffrages, et relancer la graine de démo ne les reconstruit pas.",
            },
          ],
        },
        {
          id: 'ug-deliveries',
          title: '2.10 Paquets de livraison, rapports et rapports planifiés',
          blocks: [
            {
              type: 'para',
              text: "Pour remettre le résultat à un client, il y a plus que le BOM converti lui-même : la barre d'outils de la page de détail du BOM génère un paquet de livraison (cela demande l'autorisation « BOM : export »). Il produit un classeur Excel de trois feuilles, et chaque génération ajoute une ligne au registre des livraisons. La page des rapports et les libellés de ces boutons de livraison suivent la langue de l'interface. Les feuilles :",
            },
            {
              type: 'table',
              head: ['Feuille', 'Contenu'],
              rows: [
                [
                  'Résultat de livraison',
                  'Le composant livré de chaque ligne, son niveau de confiance, la décision manuelle et la note de revue',
                ],
                [
                  "Rapport qualité d'appariement",
                  "Version de règles, total de lignes, taux d'appariement, niveaux de confiance et chaque motif de non-appariement",
                ],
                [
                  'Liste des non appariés et des composants à réapprovisionner',
                  "Les lignes qui n'ont pas encore de composant normalisé, à réapprovisionner ou à traiter à la main par le destinataire",
                ],
              ],
            },
            {
              type: 'list',
              items: [
                "Quel modèle d'export est utilisé : celui choisi dans la liste déroulante de modèles de la page de détail ; à défaut de sélection, le modèle préféré du client → le modèle activé par défaut du client → le modèle activé par défaut au niveau global → la disposition traditionnelle à 30 colonnes. Le nom du fichier, les noms de feuilles et les en-têtes du paquet suivent la langue de l'interface au moment de la génération.",
                "Quand le client exige une approbation avant livraison et que le BOM ne l'a pas encore passée, la génération d'un paquet de livraison est refusée — impossible de contourner l'approbation.",
                "Après la génération, la ligne du registre est à l'état Généré ; « Marquer comme livré » dans le bandeau de cycle de vie de la page de détail marque le BOM comme livré. La génération elle-même est auditée et émet l'événement sortant delivery.created (les systèmes abonnés par webhook le reçoivent).",
                "Un BOM livré ou gelé peut toujours être exporté et mis en paquet de livraison : ce qui est verrouillé, ce sont les opérations d'écriture qui changent le résultat, comme la revue et la relance d'appariement.",
              ],
            },
            {
              type: 'para',
              text: "« Atelier → Rapports et livraisons » dans la barre latérale répond à deux questions : comment se sont passées les conversions récentes, et quels BOM ont été livrés et où se trouvent les paquets. La fenêtre de temps en haut (7 / 30 / 90 / 365 derniers jours) s'applique aux quatre premiers onglets (la vérification des tables de vérité regarde le dernier appariement de chaque BOM et ignore la fenêtre de temps) ; les données ne couvrent que votre propre portée client, et un compte sans aucun client ne voit que des zéros.",
            },
            {
              type: 'table',
              head: ['Onglet', "Ce qu'il montre"],
              rows: [
                [
                  'Opérations',
                  "Un tableau par jour des conversions et du taux d'appariement ; le cycle de revue moyen (heures du téléversement à la revue terminée) et le taux de respect des délais SLA",
                ],
                [
                  'Qualité et suggestions',
                  "Distribution des niveaux de confiance et taux de correction manuelle ; les 15 premiers PN ou caractéristiques non appariés à réapprovisionner — traitez ce tableau du haut vers le bas, puis relancez l'appariement sur les BOM concernés ; depuis v2.36.0, les raisons de non-correspondance sont comptées à partir des diagnostics actuels des lignes en attente de revue sur la période, et les suggestions indiquent le nombre de BOM concernés et la raison principale avec un lien « Rechercher dans les composants »",
                ],
                [
                  'Performance des réviseurs',
                  'Lignes révisées par réviseur, distribution des décisions et fréquence des décisions modifiées ultérieurement (comptées sur la seule dernière décision de chaque ligne)',
                ],
                [
                  'Registre des livraisons',
                  'Une ligne par paquet de livraison généré : numéro de livraison, client, état, destinataire et heure ; le paquet lui-même peut être téléchargé',
                ],
                [
                  'Vérification des tables de vérité',
                  "Les lignes dont le repère correspond à la table de vérité et dont le premier candidat ne concorde pas avec ce qu'elle indique : type d'incohérence, BOM, ligne, ce que dit la table de vérité et premier candidat ; chaque ligne ouvre la page de détail du BOM à cette ligne",
                ],
              ],
            },
            {
              type: 'para',
              text: "La vérification des tables de vérité travaille client par client : choisissez un client, et au besoin un BOM et un type d'incohérence. Chaque BOM non archivé est vérifié sur son dernier appariement terminé, avec la table de vérité telle qu'elle est maintenant. Les lignes concordantes ne sont pas listées. Trois types d'incohérence sont listés : l'enregistrement de vérité donne une catégorie et celle du composant du premier candidat est en conflit avec elle ; l'enregistrement donne une catégorie mais la ligne n'a pas de candidat ; l'enregistrement lie un composant attendu et le premier candidat n'est pas celui-ci. La ligne au-dessus du tableau indique le nombre de BOM vérifiés, les lignes qui correspondent à la table de vérité, le nombre de lignes concordantes et le nombre de lignes invérifiables (le composant du premier candidat n'a pas de catégorie dans la bibliothèque). « Ouvrir dans le BOM » sur une ligne ouvre la page de détail du BOM à cette ligne. La vérification ne lit que les candidats du dernier appariement : après avoir ajouté ou modifié des enregistrements de vérité, relancez l'appariement du BOM pour que la vérification en tienne compte.",
            },
            {
              type: 'para',
              text: "Les rapports planifiés envoient le rapport de synthèse aux personnes concernées selon un calendrier : par e-mail aux destinataires, avec en option une poussée vers un canal de messagerie instantanée. Ils se configurent dans le back-office (le lien en haut de la page des rapports) ; chaque entrée a un nom, un type (exploitation / qualité / réviseurs / synthèse — un simple libellé pour l'instant, ce qui est envoyé reste toujours le rapport de synthèse complet), une expression cron (lundi 09:00 par défaut, dans le fuseau horaire du serveur qui exécute le Worker), la fenêtre statistique, le client et les destinataires. Chaque entrée a aussi une langue de rapport, dans laquelle sont écrits l'e-mail et le résumé pour la messagerie instantanée ; elle reprend la langue de l'interface à la création et peut être modifiée ensuite dans le back-office. L'action « Exécuter maintenant » sur la ligne du rapport planifié de la page des rapports (elle demande l'autorisation « Ouvrir le back-office ») exécute et envoie immédiatement — c'est le moyen le plus rapide de vérifier, après la première configuration, que les destinataires sont joignables.",
            },
            {
              type: 'note',
              text: "Le Worker vérifie les entrées activées une fois par minute et compile les statistiques en tant que système, sans être limité par la portée client d'un compte quelconque — avec seulement l'application en marche et pas de Worker, rien n'est envoyé ; et avec le fournisseur d'e-mail encore en mock (la valeur par défaut du dépôt), rien ne part vraiment non plus. Les dates du tableau par jour sont groupées en UTC, si bien qu'une conversion après 20:00 heure de Pékin compte pour le lendemain.",
            },
          ],
        },
        {
          id: 'ug-integrations',
          title: '2.11 Synchronisation des systèmes externes (Odoo / Jira / Confluence / webhooks)',
          blocks: [
            {
              type: 'para',
              text: "Pas besoin de recopier à la main les résultats convertis dans d'autres systèmes. AutoBOM peut écrire un BOM converti à trois endroits et consigne chaque synchronisation dans un registre de traçabilité :",
            },
            {
              type: 'table',
              head: ['Système externe', 'Ce qui est écrit', 'À la synchronisation suivante'],
              rows: [
                [
                  'Odoo (nomenclature mrp.bom)',
                  "Le produit fini est rapproché d'un modèle de produit par code (créé s'il manque) et les composants sont écrits ligne par ligne ; les lignes non appariées ne sont pas écrites",
                  'Une nomenclature mrp.bom par connexion et par BOM : créée la première fois, puis mise à jour sur place avec toutes les lignes remplacées',
                ],
                [
                  'Jira',
                  "Les lignes non appariées et à réapprovisionner deviennent un ticket (avec priorité et lien direct vers l'atelier de revue)",
                  "Le ticket ouvert de ce BOM est mis à jour ; un nouveau n'est créé qu'après sa clôture",
                ],
                [
                  'Confluence',
                  'Une page avec le rapport de qualité de conversion et le tableau de réapprovisionnement des non appariés',
                  'Créée à la première publication ; les publications suivantes du même BOM ajoutent des versions à la même page',
                ],
              ],
            },
            {
              type: 'para',
              text: "Les connexions sont configurées par les administrateurs : dans la console d'intégration du back-office (/admin/integrations) ou la collection « Connexions d'intégration » ; les créer et les modifier demande l'autorisation « Rôles : gestion ». Le mode mock ne fait que répéter et n'envoie aucune requête, tandis que live se connecte réellement au système externe (les nouvelles connexions sont en mock par défaut) ; le champ des identifiants n'accepte que le nom d'une variable d'environnement — le secret lui-même vit dans l'environnement du serveur, jamais dans la base de données. Une fois configurée, testez la connexion : en mode mock elle répond MOCK OK, en mode live elle s'authentifie réellement une fois, et en cas d'échec il est dit si le problème vient des identifiants, de l'adresse ou du réseau. Les libellés de ces boutons dans la console d'intégration suivent la langue du back-office ; la barre de synchronisation suit la langue de l'interface.",
            },
            {
              type: 'note',
              text: "Une synchronisation manuelle envoie ses requêtes depuis le processus de l'application, la synchronisation automatique tourne dans le processus du Worker : la variable d'environnement des identifiants doit être définie à la fois pour l'application et le Worker, sinon la synchronisation manuelle réussit tandis que l'automatique échoue avec « variable d'environnement non définie ».",
            },
            {
              type: 'para',
              text: "Lorsque le client a une connexion active, ou que ce BOM a déjà été synchronisé, la page de détail du BOM affiche une barre « Intégration des systèmes externes » : un bouton par connexion (« Envoyer vers Odoo », « Synchroniser Jira », « Publier vers Confluence »), un téléchargement CSV Odoo, et « Tout synchroniser » — affiché quand plus d'une connexion est active — qui synchronise vers toutes les connexions actives dans l'ordre et donne le récapitulatif d'un coup (une connexion en échec n'arrête pas les autres). Après une synchronisation apparaît un badge de traçabilité : il renvoie à l'enregistrement externe, indique s'il s'agissait d'une création ou d'une mise à jour, et porte la marque « auto » quand c'est la synchronisation automatique qui l'a écrite. Ces boutons ne sont montrés qu'aux comptes détenant l'autorisation « BOM : export » — une synchronisation écrit du contenu du BOM hors d'AutoBOM, elle est donc protégée comme un export.",
            },
            {
              type: 'para',
              text: "Lorsque « Synchronisation automatique après conversion » est activée sur une connexion, le Worker y synchronise les résultats chaque fois qu'un BOM de ce client termine sa conversion. À l'exécution, les autorisations et la portée client de la personne qui l'a activée sont revérifiées : si ce compte a été désactivé depuis, ou ne peut plus accéder au client, cette cible échoue. Le récapitulatif est réécrit dans la tâche d'import (le panneau de synchronisation de la page de détail de la tâche) et la personne est notifiée. En cas d'échec, utilisez « Réessayer les connexions en échec » sur la page de détail de la tâche : seules les connexions en échec repartent, celles qui ont réussi restent en l'état.",
            },
            {
              type: 'para',
              text: "Votre propre MES ou ERP a plutôt intérêt à s'abonner aux événements : créez un abonnement Webhook sortant dans le back-office (cela demande l'autorisation « Rôles : gestion ») avec l'URL de rappel (elle doit être en https:// et ne doit pas être une adresse intranet), le secret de signature et les événements, en pouvant se limiter à un seul client. Les événements couvrent la fin et l'échec des tâches, la fin des exports, l'approbation à quatre yeux accordée et rejetée, la livraison, et la fin ou l'échec de la synchronisation externe ; la charge utile porte une signature HMAC-SHA256 (en-tête X-AutoBOM-Signature) que le destinataire utilise pour confirmer que la requête vient bien de votre AutoBOM. Les livraisons en échec sont retentées automatiquement ; chaque livraison figure dans les livraisons récentes de la console d'intégration, où les échecs peuvent être rejoués un par un ou en lot. L'envoi de test n'expédie une charge de test qu'à cet abonnement seul, et il est refusé tant que l'abonnement est désactivé. Les événements sont livrés par le Worker.",
            },
            {
              type: 'para',
              text: "On peut aussi partir du côté d'Odoo : sur un formulaire mrp.bom, cliquez sur Convert with AutoBOM et le plugin Odoo 17 / 18 fourni avec le dépôt appelle AutoBOM pour convertir et réécrit le résultat (les lignes appariées reçoivent le composant normalisé) ; les nomenclatures de plus de 500 lignes passent automatiquement au point de terminaison asynchrone.",
            },
          ],
        },
        {
          id: 'ug-compare-records',
          title: '2.12 Enregistrements de comparaison et décisions',
          blocks: [
            {
              type: 'para',
              text: "Chaque décision prise sur les trois pages de comparaison (voir 2.3) est enregistrée comme un enregistrement de comparaison : deux versions, un BOM avant et après conversion, ou deux fichiers téléversés. Regarder une comparaison ne crée rien ; l'enregistrement est créé avec la première décision (le report en bloc de la comparaison de versions compte aussi), et une même paire de versions (ou un même BOM) n'a qu'un enregistrement en cours à la fois. L'enregistrement conserve les deux entrées, le résumé de l'instant et chaque décision ; les décisions sont seulement ajoutées, jamais réécrites — changer d'avis est une nouvelle entrée.",
            },
            {
              type: 'list',
              items: [
                "Une barre d'état apparaît au-dessus du tableau : en cours / finalisé, décidées / à décider, combien il en reste, et « Finaliser » ; le « Journal des décisions » en bas de la page liste toutes les décisions (décision, type de différence, ligne concernée, décision de revue écrite, par qui et quand), et la dernière décision prise ligne par ligne porte « Annuler cette décision ». Après chaque décision, la sélection passe à la suivante.",
                "Annulation : ajoute une entrée d'annulation ; rien n'est supprimé. Seules les décisions prises ligne par ligne peuvent être annulées, et la décision de revue qu'elles ont écrite est rouverte aussi lorsque personne n'a touché la ligne depuis ; les entrées enregistrées pour un report ou un traitement par lot ne s'annulent pas ici — modifiez-les sur la page de revue.",
                "Finaliser : possible seulement quand tout est décidé (sur la comparaison de conversion, quand le BOM n'a plus de ligne ouverte). Un enregistrement finalisé est en lecture seule — les boutons de décision disparaissent de la page et les interfaces refusent les changements ; pour continuer à décider, cliquez sur « Créer un nouvel enregistrement » pour les mêmes données.",
                "Rouvrir : la barre d'adresse porte l'identifiant de l'enregistrement, donc un rechargement ouvre le même (un enregistrement finalisé aussi) ; sans identifiant, la page cherche celui qui est en cours. La comparaison de versions et la comparaison de conversion sont recalculées à partir des données actuelles avec les décisions enregistrées appliquées ; quand les lignes du BOM ou l'exécution d'appariement ont changé depuis la création de l'enregistrement, la barre d'état indique que les décisions suivent les données telles qu'elles sont maintenant. Deux fichiers téléversés utilisent le résultat enregistré tel quel.",
                'Liste : « Enregistrements de comparaison » dans la barre latérale liste les enregistrements de votre portée de données, 20 par page, filtrables par type (comparaison de versions, comparaison de conversion, deux fichiers) et par statut (en cours, finalisé) ; « Ouvrir » revient à la page de comparaison correspondante, enregistrements finalisés compris.',
                'Permissions : voir les enregistrements demande le droit « BOM : consultation » ; les décisions de la comparaison de versions et de la comparaison de conversion demandent le droit « BOM : revue manuelle », celles de deux fichiers téléversés le droit « BOM : téléverser et convertir ». Un compte limité à la consultation voit les enregistrements mais aucun bouton de décision.',
              ],
            },
            {
              type: 'note',
              text: "Les collections « Enregistrement de comparaison » et « Décisions de comparaison » du back-office sont en lecture seule ; créer un enregistrement, décider, annuler et finaliser écrivent chacun une entrée d'audit (un report en bloc en écrit une).",
            },
          ],
        },
        {
          id: 'ug-solder',
          title: '2.12 Brasage BOM',
          blocks: [
            {
              type: 'para',
              text: "Le brasage BOM est une aide à l'étape de soudure ; l'entrée se trouve dans le groupe « Poste de travail » de la barre latérale. Téléversez les fichiers de coordonnées de placement d'une carte, avec en option une BOM et un contour de carte au format DXF, ou à la place une page exportée d'InteractiveHtmlBom : les composants sont posés sur un dessin de carte interactif. Le tableau de gauche liste les lignes de BOM groupées par valeur et empreinte, la droite est une vue de carte zoomable et retournable, et vous cochez les lignes au fur et à mesure, avec une progression tenue par personne. La consultation demande la permission « Brasage BOM : consultation ».",
            },
            {
              type: 'steps',
              items: [
                'Dans le formulaire « Téléverser une nouvelle carte », remplissez le titre (facultatif ; à défaut, le nom de carte des fichiers ou de la page) et le client (facultatif).',
                'Choisissez les fichiers de coordonnées de placement (plusieurs à la fois, par exemple un par face) ; ajoutez la BOM et le contour DXF si vous les avez. Sans coordonnées de placement, vous pouvez sélectionner à la place une seule page exportée d’InteractiveHtmlBom.',
                'Cliquez sur « Créer la carte » : l’analyse se fait en même temps que la requête (pas de file d’attente) et, en cas de succès, vous arrivez directement sur la page de la carte. Les formats non reconnus, les fichiers au-delà des limites et les fichiers vides affichent leur raison dans le formulaire.',
                '« Mes cartes de brasage » en dessous liste les cartes de la plus récente à la plus ancienne (composants, face supérieure, face inférieure, source, client), 20 par page ; le titre ouvre le plan de travail de la carte.',
              ],
            },
            {
              type: 'table',
              head: ['Entrée', 'Obligatoire', 'Formats', 'Remarques'],
              rows: [
                ['Coordonnées de placement', 'Obligatoire (ou la page ibom)', 'quatre formats : .txt / .csv / .xlsx / .xlsm', 'Texte pick-and-place exporté d’Altium Designer. L’en-tête reconnaît la colonne de repères (Designator / RefDes) et les colonnes de coordonnées (Mid X / Center-X / X) ; le fichier devrait porter une déclaration d’unités, et la colonne de couche (T, TopLayer, BottomLayer, etc.) décide de la face. Les lignes sans couche comptent comme face supérieure, avec une note ; un fichier sans colonne d’empreinte fonctionne aussi (les empreintes viennent de la feuille BOM ; sans BOM, les composants sont dessinés en cadres de repère, avec une note) ; un fichier .txt est découpé sur les blancs, et un contenu séparé par des virgules est lu comme un CSV'],
                ['BOM', 'Facultatif', 'quatre formats : .csv / .txt / .xlsx / .xlsm', 'Ajoute valeur, empreinte et remarques à chaque repère. Une colonne Designator est nécessaire ; plusieurs repères dans une cellule et les écritures d’intervalle comme R1-R5 se lisent toutes les deux ; sans colonne de quantité, on compte les repères'],
                ['Contour DXF', 'Facultatif', '.dxf', 'La forme de la carte, au format texte ASCII seulement ; les unités suivent $INSUNITS du fichier. Sans contour, un rectangle à 3 mm autour des composants sert d’approximation'],
                ['Page exportée ibom', 'Facultatif (remplace les trois entrées ci-dessus)', '.html', 'Une page exportée avec InteractiveHtmlBom par quelqu’un d’autre : seules les données de la carte qu’elle contient sont prises, et la page est toujours rendue par ce site. Les exports enregistrés avec compression ne peuvent pas être lus et sont refusés'],
              ],
            },
            {
              type: 'para',
              text: "Export depuis Altium Designer (les étapes ont été vérifiées dans la documentation officielle d'Altium) : ouvrez le PCB et lancez File » Assembly Outputs » Generates pick and place files ; dans la boîte Pick and Place Setup, réglez Units sur Metric, cochez CSV et/ou Text sous Formats et activez les colonnes Center-X et Center-Y. Ne cochez pas Y-Flip Bottom Side Components (l'option qui inverse le signe des Y de la face inférieure) — la plateforme lit les deux faces dans un même sens de coordonnées, et avec l'option activée les composants du dessous ressortent inversés verticalement dans la vue de carte. Pour la BOM, lancez Reports » Bill of Materials et exportez via Export Options en MS-Excel ou CSV, en gardant la colonne Designator dans la sortie. Pour le contour de la carte, lancez File » Export » DXF/DWG dans l'éditeur PCB (ou ajoutez une sortie d'export sous AutoCAD dwg/dxf PCB dans un OutputJob), et dans la boîte Export to AutoCAD réglez Format sur DXF et Units sur Metric, puis cochez la couche qui porte le contour (généralement une couche mécanique ou la couche Keep-Out) ; la plateforme lit un DXF texte ASCII, avec les unités données par $INSUNITS dans le fichier.",
            },
            {
              type: 'list',
              items: [
                'Tableau de gauche : les colonnes sont Fait (case à cocher), Valeur, Empreinte, Repères, Quantité et Face. La barre d’outils propose la recherche (« Rechercher valeur, empreinte ou repère », sans distinction de casse), le filtre de face (Toutes les faces / Face supérieure / Face inférieure), le filtre de brasage (Toutes / À braser / Brasée) et la progression (brasées sur le total des repères).',
                'Clavier : ↑ ↓ déplacent la ligne courante (après filtrage, seulement entre les lignes encore visibles) ; Espace marque toute la ligne courante brasée ou l’annule. Quand le focus est dans une zone de texte, un bouton ou une case à cocher, Espace n’est pas intercepté.',
                'Repérage mutuel : cliquer une ligne — ou y arriver au clavier — met le groupe en surbrillance sur la carte (les composants de l’autre face aussi, visibles par leur contour quand la carte les cache) ; cliquer un composant sur la carte sélectionne la ligne correspondante et l’amène à l’écran.',
                'La « Vue de la carte » à droite est la visionneuse InteractiveHtmlBom intégrée à une page de ce site : on bascule entre face / deux faces / dos (F / FB / B), et le menu de réglages garde le mode sombre, la sérigraphie, la visibilité des plots et l’enregistrement d’une image ; le thème suit le commutateur clair/sombre de l’en-tête. La vue est générée depuis les placements : des approximations des corps et des plots (plots seulement pour les composants à deux pattes dont le code de taille est reconnu), pas le dessin complet lu depuis un fichier de conception PCB.',
                'Séparation et plein écran : une barre verticale entre le tableau et la vue de la carte permet de régler la largeur des deux panneaux (25 %–75 %) ; un double-clic rétablit la valeur par défaut (tableau 46 %), et une fois la barre focalisée les flèches déplacent de 2 % (5 % avec Maj), Début / Fin vont aux extrémités et Entrée rétablit le défaut ; le rapport est mémorisé dans votre navigateur. Le bouton « Plein écran » en haut à droite de la page met toute la page en plein écran ; cliquez de nouveau sur « Quitter le plein écran » ou appuyez sur Échap pour revenir.',
                'Notes d’import : les constats de l’analyse (déclaration d’unités manquante, colonne de couche manquante, repères en double, empreintes sans code de taille reconnaissable, etc.) sont repliés dans la liste « Notes d’import » en haut de la page.',
                'Repères seulement dans la BOM : les repères présents dans la BOM mais absents des coordonnées sont listés sur leur propre dernière ligne (sans case à cocher) ; ils ne peuvent pas entrer dans la vue de carte.',
              ],
            },
            {
              type: 'note',
              text: 'La progression est un enregistrement par personne et par carte : un cochage ou un décochage enregistre toute la liste immédiatement, et un échec rétablit l’ancien état en le signalant. Lire et écrire sa propre progression demande seulement la permission « Brasage BOM : consultation ».',
            },
            {
              type: 'table',
              head: ['Permission', 'Ce qu’elle permet', 'Rôles préconfigurés qui la tiennent'],
              rows: [
                ['solder.read (Brasage BOM : consultation)', 'Voir les cartes de brasage, leur détail, les données de la visionneuse et sa propre progression de soudage (la lire et l’écrire demande seulement celle-ci)', 'Administrateur système, Ingénieur matériaux, Auditeur en lecture seule, Utilisateur'],
                ['solder.upload (Brasage BOM : envoi et suppression)', 'Téléverser des coordonnées de placement, des BOM, des contours ou des pages ibom pour créer des cartes ; supprimer ses propres cartes', 'Administrateur système, Ingénieur matériaux, Utilisateur'],
              ],
            },
            {
              type: 'para',
              text: 'Supprimer une carte demande la permission « Brasage BOM : envoi et suppression » et se limite aux cartes que vous avez créées vous-même (les comptes dont la portée de données est « tout » font exception). La suppression porte loin : la progression de tout le monde sur cette carte part avec elle, tandis que les fichiers originaux et les données de la carte dans le stockage d’objets restent et sont traités par la réconciliation de stockage et le retour des orphelins de la console de maintenance des données. Une boîte de confirmation nomme ces deux conséquences ; créer et supprimer une carte écrivent chacun une entrée d’audit.',
            },
            {
              type: 'note',
              text: 'Limites : un fichier est plafonné à 10 Mo et une carte à 20 000 repères ; les sélecteurs de fichiers des coordonnées de placement et de la BOM proposent les quatre formats que l’analyseur lit (.csv / .txt / .xlsx / .xlsm), et l’ancien format .xls n’est pas lu. pnpm seed:demo crée une carte de démonstration fictive (ExampleWorks_ControlBoard_R03) pour le compte d’essai, afin que la démo en ligne montre à quoi ressemble le brasage BOM.',
            },
          ],
        },
      ],
    },
    {
      id: 'ug-data',
      title: '3. Consultation des données',
      sections: [
        {
          id: 'ug-materials',
          title: '3.1 Recherche de composants',
          blocks: [
            {
              type: 'para',
              text: "Combinez un mot-clé avec des filtres de catégorie, de fabricant, de boîtier et de cycle de vie. La page du composant affiche la fiche de référence, les paramètres normalisés (affichés en notation d'ingénieur, par exemple 1000 R en 1 kΩ) et les alias de PN.",
            },
            {
              type: 'steps',
              items: [
                'Saisissez un mot-clé (code composant, nom normalisé, PN fabricant ou fabricant fonctionnent tous).',
                'Restreignez avec des conditions de catégorie, de fabricant, de boîtier et de cycle de vie, puis appliquez les filtres.',
                'Cliquez sur un code composant pour ouvrir sa page de détail avec les paramètres, les alias et le reste de la fiche de référence.',
              ],
            },
            {
              type: 'para',
              text: "Les codes composants sont des codes AB (AB suivi de chiffres, par exemple AB00000000001, depuis le 2026-12-19) : l'import d'une bibliothèque de composants convertit automatiquement la colonne du code composant en codes AB — un code purement numérique est complété par des zéros à gauche jusqu'à 11 chiffres (au-delà de 11 chiffres, le nombre d'origine est collé après AB tel quel) ; un code contenant des lettres ou des symboles devient un numéro à 11 chiffres commençant par AB9, attribué dans l'ordre ; un code déjà au format AB reste inchangé. Réimporter le même classeur ne crée aucun nouveau composant et garde les codes ; une ligne dont le code converti entrerait en collision avec un autre composant part dans les enregistrements de pré-stockage de cet import avec sa raison, sans jamais écraser un autre composant. Une bibliothèque déjà importée est convertie par une migration lors de la mise à niveau vers cette version. Le code d'origine n'est conservé que dans le champ interne « ancien code composant » (legacyCode) de la fiche du composant : seuls les comptes détenant l'autorisation « Données : maintenance » peuvent le voir dans le panneau d'administration, et les pages, les exports et l'API ouverte ne le renvoient jamais. La colonne du composant attendu de l'import de table de vérité, la liaison manuelle dans l'atelier de revue et la colonne du code composant de l'import de données de prix acceptent le nouveau code comme le code d'origine, et la recherche de composants trouve aussi un composant par son code d'origine.",
            },
            {
              type: 'para',
              text: "La page de détail contient aussi une section « Coût et transformation » : catégorie de processus, famille de boîtiers, code de frais de transformation (texte brut et clé normalisée), base de coût, coût d'achat, coût total d'origine et version de la liste de règles. Ils sont calculés par l'import de la bibliothèque de composants à partir de trois colonnes du classeur (méthode d'insertion, code de frais de transformation, coût total) ; quiconque peut voir le composant peut voir cette section, avec la même visibilité que les paramètres normalisés. Une ligne existante pas encore ventilée, ou un classeur sans ces colonnes, affiche un tiret cadratin dans les emplacements vides. Les quatre valeurs de la base de coût : « Coût scindé » signifie que le coût total a été ventilé avec la liste de règles de ce moment-là (coût total moins frais de base donne le coût d'achat ; la ligne enregistre quelle version de liste et quelle règle de base ont été utilisées) ; « Aucune règle » signifie qu'il n'y avait pas encore de liste de règles ou qu'aucune règle ne correspondait, et le coût d'achat est alors enregistré comme coût total en attendant ; « Coût total fictif » et « Pas de coût total » ne ventilent pas et laissent les deux champs vides. Après une mise à niveau, les trois cellules des composants existants (dans le JSON de paramètres) doivent être déplacées vers les champs : le worker exécute un tour de remplissage 45 secondes après le démarrage, ou lancez pnpm materials:backfill-costs sur le serveur. Les lignes sans les trois cellules sont enregistrées « Pas de coût total » et ne sont plus scannées ; relancer ne traite que ce qui reste. Après la publication de la liste de règles, relancez une fois : les lignes enregistrées « Aucune règle » avant sont reventilées avec la liste en cours (relancer sous la même version de liste ne change rien, et les lignes d'autres bases comme « Coût scindé » ne sont pas touchées).",
            },
          ],
        },
        {
          id: 'ug-libraries',
          title: '3.2 Mes bibliothèques de composants',
          blocks: [
            { type: 'para', text: 'Les données de composants sont réparties par bibliothèque. La bibliothèque système est maintenue par la plateforme et utilisable par tous les comptes ; vous pouvez aussi créer votre propre bibliothèque, y importer le classeur de composants de votre entreprise et apparier vos BOM sur elle. Une bibliothèque que vous avez créée n’est visible et utilisable que par vous et les comptes avec lesquels vous la partagez (hors rôles d’administration dont la portée des données est « Tout ») : les autres comptes ne voient ni la bibliothèque, ni ses composants, ni ses tâches d’import.' },
            {
              type: 'steps',
              items: [
                'Ouvrez « Mes bibliothèques de composants » dans la barre latérale, saisissez un nom (obligatoire, 60 caractères au plus) et une description sous « Nouvelle bibliothèque de composants », puis cliquez sur « Créer ».',
                'Sur cette ligne, choisissez votre classeur de composants avec « Choisir un fichier » (.xlsx ou .xlsm, en-têtes sur la première ligne) ; vous pouvez d’abord cliquer sur « Aperçu » pour voir combien de composants seraient ajoutés ou modifiés (rien n’est écrit), puis sur « Importer des composants ». La liste s’actualise toutes les 4 secondes ; une fois la tâche terminée, le nombre de composants et la révision de la ligne sont mis à jour et la colonne d’état affiche « Terminé ».',
                'Revenez dans « Conversion BOM » et choisissez votre bibliothèque sous « Bibliothèque de composants » (quand vous en avez une, la plus récemment modifiée est présélectionnée) ; le reste de la procédure est inchangé.',
              ],
            },
            { type: 'para', text: 'Format du classeur : il faut au moins une colonne de code composant et une colonne de nom de composant. Les colonnes de référence fabricant, de boîtier, de catégorie et de paramètres (résistance, capacité, tolérance, tension, puissance, inductance…) sont toutes reconnues, avec des en-têtes en chinois ou en anglais (par exemple MaterialCode, Name, ManufacturerPN, Package, Category, Resistance, Capacitance, Tolerance, Voltage, Power, Inductance). En cas de doute, cliquez sur « Télécharger le classeur d’exemple » au-dessus de la liste et suivez-le.' },
            { type: 'para', text: 'Contrairement à la bibliothèque système, votre propre bibliothèque conserve les codes composants du classeur : ils ne sont pas convertis en codes AB. La mise à jour se fait par code composant : réimporter le même code écrase ce composant (ses paramètres et ses alias sont reconstruits à partir du nouveau fichier), tandis que les composants absents du fichier ne sont pas touchés. Chaque compte peut créer au plus 20 bibliothèques.' },
            { type: 'para', text: 'Une exécution d’appariement ne cherche que dans une seule bibliothèque. Avec votre bibliothèque sélectionnée, les candidats de ce BOM ne proviennent que de cette bibliothèque ; les composants de la bibliothèque système n’y participent pas. L’exécution enregistre quelle bibliothèque et quelle révision elle a utilisées (visibles sur la page de détail de l’exécution), et les relancements ultérieurs gardent par défaut la bibliothèque enregistrée sur le BOM.' },
            { type: 'para', text: 'Chaque import réussi et chaque restauration enregistre une révision (de la plus récente à la plus ancienne, avec le fichier source, l’auteur et un résumé des différences : combien de composants ajoutés, modifiés, inchangés et supprimés, plus des exemples de codes). Cliquez sur « Révisions » sur la ligne pour les voir ; les comptes autorisés à restaurer (le propriétaire, un membre importateur ou gestionnaire, ou un rôle à portée de données « Tout » avec « Composants : modification ») peuvent « Restaurer cette révision » : elle est enregistrée comme une nouvelle révision (le numéro augmente encore, l’historique est conservé) et remet les composants, paramètres et alias dans l’état de cette révision ; les composants présents seulement dans la dernière révision sont supprimés s’ils ne sont référencés par aucun candidat d’appariement, décision de revue, relevé d’utilisation, prix, devis, enregistrement de vérité ou demande de modification, sinon ils sont désactivés. Cliquez sur « Exporter en Excel » sur la ligne pour télécharger la bibliothèque sous forme de classeur aux mêmes colonnes que le format d’import. « Sauvegarde et restauration » au-dessus de la liste (depuis v2.35.0) exporte toutes vos bibliothèques privées dans une sauvegarde JSON, ou restaure une sauvegarde en nouvelles bibliothèques privées (les bibliothèques existantes ne sont jamais écrasées, un nom identique au contenu différent reçoit un suffixe numéroté, restaurer deux fois la même sauvegarde l’ignore ; la bibliothèque système et celles partagées avec vous ne sont pas incluses). Rapport de réutilisation (depuis v2.36.0) : cliquez sur « Rapport de réutilisation » sur la ligne pour voir comment les BOM ont confirmé les composants de cette bibliothèque — composants utilisés / total et taux d’utilisation, BOM et projets concernés, composants les plus réutilisés et ceux pas encore utilisés ; l’utilisation est comptée dans les clients visibles par ce compte.' },
            { type: 'para', text: 'Le compte d’essai de la démo en ligne dispose de deux bibliothèques privées de démonstration (passifs courants, et composants et interfaces, une douzaine de composants d’exemple chacune) : ouvrez « Mes bibliothèques de composants » pour voir les bibliothèques privées, les révisions et vos propres codes, et choisissez une bibliothèque sur le formulaire d’import pour apparier ; `pnpm seed:demo` exécuté en local les crée aussi.' },
            { type: 'note', text: 'Une bibliothèque privée appartient au compte qui l’a créée et peut être partagée avec d’autres comptes comme membres : cliquez sur « Membres » sur la ligne et ajoutez un membre par e-mail ou nom d’utilisateur comme Lecteur (lecture et appariement uniquement), Importateur (importe aussi des feuilles de composants et restaure des révisions) ou Gestionnaire (renomme aussi et gère les membres) ; retirer un membre lui enlève immédiatement l’accès en lecture et à l’appariement. Seul le propriétaire peut supprimer une bibliothèque. Sans partage, les collègues qui ont le client dans leur portée voient le BOM et ses candidats, mais le composant auquel un candidat renvoie est dans votre bibliothèque, donc ils ne peuvent pas le lire (la colonne du composant reste vide ; le détail du score conserve le code composant et la référence du moment de l’appariement) ; pour donner à une équipe un même jeu de données de composants, partagez-la avec des membres ou demandez à un administrateur de l’importer dans la bibliothèque système. Supprimer une bibliothèque supprime aussi ses composants, paramètres et alias. Une bibliothèque dont des composants sont référencés par des candidats d’appariement, des décisions de revue, des prix ou des enregistrements de vérité ne peut pas être supprimée : renommez-la, ou créez une autre bibliothèque et importez-la dedans. La liaison manuelle de l’atelier de revue, les favoris de composants et les relevés d’utilisation d’un composant ne peuvent désigner que des composants des bibliothèques que vous pouvez utiliser (la bibliothèque système, vos propres bibliothèques et celles partagées avec vous) ; les demandes de modification de composants ne concernent que la bibliothèque système.' },
          ],
        },
        {
          id: 'ug-governance',
          title: '3.3 Gouvernance des données composants',
          blocks: [
            {
              type: 'para',
              text: "Plus la bibliothèque de composants grandit, plus les problèmes s'accumulent : des composants sans boîtier ni paramètres, un même PN saisi deux fois, des catégories et des fabricants orthographiés de façon incohérente. La page de gouvernance des données composants (/materials/governance, ouverte via « Gouvernance des données et catégories » sur la Recherche de composants) réunit ces quatre types de problèmes en un seul endroit. La consulter demande l'autorisation « Composants : consultation » ; fusionner directement des composants et trancher des demandes de modification demande « Composants : modification ».",
            },
            {
              type: 'table',
              head: ['Onglet', "Ce qu'il montre, ce qu'il faut faire"],
              rows: [
                [
                  'Qualité des données et champs manquants',
                  'Les champs manquant le plus souvent (vérifiés point par point contre le modèle de paramètres de la catégorie) et les composants les moins bien notés à compléter ; cliquez sur un code composant pour ouvrir sa page de détail et renseigner les paramètres. Le score est calculé à la lecture de la page, un modèle modifié ne demande donc pas de réimport',
                ],
                [
                  'Doublons',
                  "Les composants groupés par leur PN fabricant normalisé : quand un même PN correspond à plusieurs composants actifs, ils forment un groupe dont la première ligne est le composant principal et les autres des doublons. Le chiffre en haut est le nombre total de groupes de doublons de la bibliothèque ; la liste n'a de place que pour les 30 plus gros, tapez donc une partie du PN fabricant dans la zone de recherche pour atteindre celui que vous cherchez. Une ligne en doublon propose « Fusionner dans … » (demande « Composants : modification » ; un dialogue de confirmation s'ouvre d'abord ; sans approbation) et « Demander une fusion » (passe par une demande de modification tranchée par quelqu'un d'autre)",
                ],
                [
                  'Modèles de catégories et fabricants',
                  "L'arbre des catégories de composants (le modèle de paramètres effectif de chaque niveau ; les sous-catégories héritent de leurs parents) et les données de référence des fabricants (niveau, pays ou région, alias). Lecture seule ici ; créez et modifiez dans les formulaires « Catégories de composants » et « Fabricants » du back-office",
                ],
                [
                  'Demandes de modification',
                  "Quatre filtres — Toutes / En attente / Approuvées / Rejetées — avec 20 lignes par page ; chaque ligne indique la cible, la modification proposée, le motif et le demandeur. Dans la colonne de la modification proposée, une demande en attente s'affiche « actuelle → proposée » et une demande approuvée « avant → après ». Les personnes détenant « Composants : modification » cliquent sur « Approuver » ou « Rejeter », et un rejet exige un motif",
                ],
                [
                  'Taux de réutilisation',
                  "Les vingt composants les plus réutilisés (réutilisations, nombre de projets), le nombre de composants utilisés une seule fois, et le taux de réutilisation par client — les lignes utilisant un composant déjà employé dans un autre projet avant le premier import, divisées par les lignes avec un composant confirmé. Les données sont dérivées de la synchronisation périodique à partir des décisions de revue ; une ligne tout juste confirmée peut mettre jusqu'à une minute à apparaître. Un compte dont la portée est limitée à certains clients ne voit que les données d'utilisation de ses propres clients",
                ],
              ],
            },
            {
              type: 'list',
              items: [
                "Après une fusion : le composant principal reste et devient le seul actif désormais ; les doublons ne sont pas supprimés — ils sont désactivés et passés au cycle de vie EOL, si bien que les candidats et décisions des BOM historiques renvoient toujours vers eux. La fusion écrit une entrée d'audit.",
                'Les codes et PN des doublons deviennent des alias du composant principal, et leurs paramètres structurés sont recopiés — les valeurs que le composant principal possède déjà ne sont jamais écrasées, seuls les champs vides sont remplis. Une fusion ne peut pas être annulée, vérifiez donc la ligne principale avant de confirmer.',
              ],
            },
            {
              type: 'steps',
              items: [
                "Une demande a trois points d'entrée : « Nouvelle demande » en haut à droite de l'onglet Demandes de modification ; « Demander une modification » et « Demander la désactivation » dans l'en-tête de la page de détail du composant (le dialogue s'ouvre avec ce composant et ses champs préremplis avec les valeurs actuelles) ; « Demander une fusion » sur une ligne en doublon de l'onglet Doublons.",
                "Dans le dialogue, choisissez le type de demande (créer un composant, mettre à jour, désactiver, ou fusionner un doublon), choisissez le composant cible (tapez une partie d'un code, d'un nom ou d'un PN fabricant pour chercher), remplissez les champs à modifier et le motif (obligatoire). Une mise à jour ne soumet que les champs qui diffèrent des valeurs actuelles.",
                "Après la soumission, vous revenez à la liste, la nouvelle demande épinglée en tête et surlignée ; les autres comptes détenant « Composants : modification » reçoivent la notification « Demande de modification de composant en attente d'approbation ». La demande est vérifiée dès la soumission : un code déjà pris, une valeur invalide, une relation inexistante ou une mise à jour qui ne change rien sont refusés, avec le motif affiché dans le dialogue.",
                "Celui qui tranche clique sur « Approuver » ou « Rejeter » sur une ligne en attente (un rejet exige un motif). Une fois approuvée, la modification prend effet selon le type : le composant est créé, la cible est modifiée, il est désactivé et marqué EOL, ou la fusion s'exécute ; les valeurs des champs avant la modification sont enregistrées en même temps sur la demande et dans l'enregistrement d'audit de cette décision. Le demandeur reçoit une notification dont le lien mène directement à cette demande.",
              ],
            },
            {
              type: 'note',
              text: "Règles : personne ne tranche sa propre demande (administrateurs système exceptés) ; une demande tranchée ne peut pas l'être une seconde fois — quand deux personnes tranchent presque en même temps, la seconde attend la validation de la première puis reçoit le même refus « déjà tranchée », une demande n'est donc tranchée qu'une fois ; l'approbation et la modification des données sont validées dans la même transaction. « actuelle → proposée » n'est affiché que pour les demandes en attente ; une demande approuvée s'affiche « avant → après », avec les valeurs d'avant modification enregistrées au moment de l'approbation (si quelqu'un a modifié le champ entre-temps, c'est la valeur au moment de l'approbation qui compte) ; les demandes rejetées et les demandes approuvées avant la mise à niveau montrent les valeurs proposées seulement. Un champ qui était vide s'affiche « — » côté avant, et « (effacé) » côté proposée signifie que le champ doit être vidé. Quand le code a été pris entre-temps, que le nœud de catégorie ou la fiche fabricant a été supprimé, ou que le composant cible a été supprimé après la soumission, l'approbation est refusée : la demande reste en attente et peut être rejetée.",
            },
          ],
        },
        {
          id: 'ug-runs',
          title: "3.4 Exécutions d'appariement",
          blocks: [
            {
              type: 'para',
              text: "Chaque exécution d'appariement est consignée avec son nombre de lignes, son taux d'appariement, sa durée et la version de règles utilisée. La page de l'exécution montre la répartition des sources d'appariement du premier candidat et le premier candidat de chaque ligne, avec son score et son motif.",
            },
            {
              type: 'steps',
              items: [
                'Filtrez les exécutions par statut (terminées / en échec / en cours).',
                'Ouvrez une exécution pour voir les candidats de chaque ligne et la composition de leur score.',
                "Après ajustement des règles, utilisez « Relancer l'appariement » pour produire une nouvelle série de résultats ; les exécutions antérieures sont conservées et comparables.",
              ],
            },
          ],
        },
        {
          id: 'ug-reuse',
          title: '3.5 Taux de réutilisation des composants',
          blocks: [
            {
              type: 'para',
              text: "Le taux de réutilisation des composants répond à la question : combien de BOM utilisent ce composant, et un autre projet l'a-t-il employé avant ? Quand un ingénieur confirme pendant la revue qu'une ligne utilise ce composant, le système enregistre une utilisation ; les nombres de réutilisation et les taux sont dérivés de ces décisions confirmées, jamais écrits par l'import lui-même. La dérivation tourne une fois par minute dans le worker : une ligne tout juste confirmée peut mettre jusqu'à une minute à apparaître, et lorsque la confirmation est annulée (la ligne rouverte), elle cesse de compter après le même délai, d'au plus une minute.",
            },
            {
              type: 'table',
              head: ['Où le voir', "Ce qu'il montre"],
              rows: [
                [
                  'Liste de recherche de composants',
                  "La colonne « Réutilisations » (le nombre de BOM qui ont utilisé le composant) ; cliquez sur l'en-tête pour trier par elle, du plus au moins réutilisé",
                ],
                [
                  'Le bloc « Réutilisation » de la page de détail du composant',
                  "Réutilisations, nombre de projets (client et nom de projet distincts), première et dernière utilisation, et en dessous la liste des projets groupés par client et projet, chaque groupe avec les BOM qui ont utilisé le composant (jusqu'à cinq, avec un lien vers le détail du BOM), de la plus récente à la plus ancienne, paginée",
                ],
                [
                  "L'onglet « Taux de réutilisation » de la page de gouvernance des composants",
                  'Les vingt composants les plus réutilisés, le nombre de composants utilisés une seule fois, et le taux de réutilisation par client',
                ],
                [
                  "La barre d'indicateurs de la page de détail du BOM",
                  'Le taux de réutilisation de ce BOM : les lignes utilisant un composant déjà employé dans une autre combinaison client plus projet avant le premier import de ce BOM, divisées par les lignes avec un composant confirmé, en pourcentage à une décimale',
                ],
              ],
            },
            {
              type: 'note',
              text: "Réutiliser le même composant dans un même projet ne compte pas — la réutilisation, c'est qu'un autre projet l'a employé avant. Un compte dont la portée est limitée à certains clients ne voit que les données d'utilisation de ses propres clients (nombres de réutilisation, liste des projets et taux par client compris) ; les données de référence des composants elles-mêmes restent visibles à tout compte détenant « Composants : consultation ». Un administrateur peut déclencher manuellement une passe de synchronisation (demande « Données : maintenance »).",
            },
          ],
        },
      ],
    },
    {
      id: 'ug-rules',
      title: '4. Centre de règles',
      sections: [
        {
          id: 'ug-truth',
          title: '4.1 Tables de vérité clients',
          blocks: [
            {
              type: 'para',
              text: "Une table de vérité est une expérience confirmée par client : un mappage du motif de repères vers la catégorie et le boîtier (par exemple, chez le client Aurora, un repère commençant par R signifie résistance). Une correspondance de vérité pendant l'appariement augmente la confiance de catégorie et réordonne les candidats.",
            },
            {
              type: 'para',
              text: "Hors de l'appariement, la table de vérité sert aussi à vérifier les résultats : quand un enregistrement de vérité correspond au repère d'une ligne, le premier candidat est-il bien ce que l'enregistrement indique ? L'onglet « Vérification des tables de vérité » de « Rapports et livraisons » vérifie les appariements réels, et la simulation avant publication vérifie la référence et le brouillon (voir la section Versions de règles).",
            },
            {
              type: 'para',
              text: "Le composant attendu sert par défaut uniquement à vérifier les résultats et ne prend pas part à l'appariement : quand un enregistrement de vérité correspond au repère d'une ligne, l'appariement se contente comme avant d'augmenter ou de baisser les candidats selon la catégorie de l'enregistrement, et seule la vérification regarde si le premier candidat de la ligne est le composant attendu. L'import en lot peut comporter une colonne du composant attendu (en-tête 期望物料 ; sans cette colonne, rien ne change) : la cellule contient un code composant, ou un PN de fabricant qui correspond à un seul composant de la bibliothèque de composants — un code composant est résolu qu'il s'agisse du code AB ou du code d'avant la conversion. Une ligne dont la cellule est vide est importée comme avant, sans composant attendu. Une cellule qui ne désigne aucun composant, ou un PN qui correspond à plusieurs composants sans qu'on puisse dire lequel était visé, empêche sa ligne d'être importée ; la raison figure sur la page de détail de la tâche d'import, sous « Statistiques d'écriture formelle » (invalid est le nombre de lignes non écrites et issues liste les 50 premières raisons, avec leur numéro de ligne). Pour que l'appariement utilise tout de même le composant attendu, ouvrez « Règles → Profils d'appariement » depuis la barre latérale et donnez au « Score du composant attendu (table de vérité) » une valeur supérieure à 0 : les lignes qui correspondent à la table de vérité reçoivent alors le composant attendu de l'enregistrement comme candidat, avec ce score, et il concurrence les autres candidats ; sur les lignes où il arrive en tête, la vérification n'est plus un contrôle indépendant.",
            },
            {
              type: 'note',
              text: 'La signature (client|motif de repères|catégorie|boîtier) est tenue par le système. Les entrées de vérité ne touchent que les appariements ultérieurs ; les résultats existants ne changent pas.',
            },
            {
              type: 'steps',
              items: [
                "Ouvrez « Tables de vérité client » et cliquez sur la pastille d'un client pour voir les entrées de ce client (le nombre sur la pastille est le total).",
                'Ajoutez une entrée : remplissez le motif de repères (par exemple R\\d+ ou R), la catégorie (par exemple résistance) et, facultatif, le boîtier.',
                'Modifiez une ligne sur place pour changer le mappage, et cherchez un code composant pour le lier comme composant attendu.',
                'Pour un client pas encore dans le système, cliquez sur « Nouveau client » (le code est généré si le champ reste vide).',
                "Import en lot : téléversez un Excel de table de vérité via « Administration → Tâches d'import » (colonnes : nom du client, motif de repères, catégorie, boîtier, et au besoin une colonne du composant attendu, voir ci-dessous).",
              ],
            },
          ],
        },
        {
          id: 'ug-regex',
          title: "4.2 Opérateurs d'expressions régulières",
          blocks: [
            {
              type: 'para',
              text: 'Les opérateurs normalisent les multiples façons dont les clients écrivent leurs spécifications en paramètres normalisés : 2N2 = 2.2 nF, 22K2 = 22.2 kΩ, 3V3 = 3.3 V, ±1% = tolérance F. Les opérateurs appartiennent à une version de règles et peuvent être activés, désactivés et testés.',
            },
            {
              type: 'table',
              head: ["Mot-clé du nom d'opérateur", 'Type de paramètre', 'Exemple'],
              rows: [
                ['电阻 (resistance)', 'Résistance', '22K2 → 22.2 kΩ'],
                ['容量 (capacitance)', 'Capacité', '2N2 → 2.2 nF'],
                ['电压 (voltage)', 'Tension', '3V3 → 3.3 V'],
                ['公差 (tolerance)', 'Tolérance', '±1% → F'],
              ],
            },
            {
              type: 'para',
              text: 'Unités de tension : une tension écrite en alternatif (275VAC, AC 220V) est normalisée en VAC, VRRM est conservé tel quel, et tout le reste (100V, 100VDC, 3V3) devient VDC. Lors de la comparaison, VDC et VRRM sont comparés par valeur comme un seul paramètre, tandis que VAC est une grandeur distincte. Les unités de capacité et les unités inductives ne distinguent pas la casse (2.2UF est reconnu).',
            },
            {
              type: 'note',
              text: "Les opérateurs ne se modifient que dans les versions en brouillon. Une version publiée ou archivée est verrouillée ; utilisez « Copier vers un nouveau brouillon » pour modifier les opérateurs. L'extraction intégrée couvre les formats courants ; les opérateurs comblent les manques.",
            },
            {
              type: 'steps',
              items: [
                "Pendant l'ajout ou la modification d'un opérateur, l'« Aperçu du motif » sous le formulaire s'actualise à mesure de la saisie : il surligne la correspondance dans chaque ligne d'exemple, liste les groupes capturés et montre ce que l'opérateur extrait à l'import.",
                "Le type d'un opérateur est déduit du mot-clé de son nom. Un opérateur dont le nom n'a pas de mot-clé est traité comme une expression régulière générique et écarté à l'import ; les opérateurs de type « boîtier » ne sont pas écrits non plus aujourd'hui dans les indications de paramètres. L'aperçu signale les deux cas.",
                "L'enregistrement soumet le motif à un test de temps : une expression régulière qui provoque de nombreux retours arrière (par exemple des quantificateurs imbriqués comme (a+)+) est rejetée.",
              ],
            },
          ],
        },
        {
          id: 'ug-versions',
          title: '4.3 Versions de règles',
          blocks: [
            {
              type: 'para',
              text: "Les règles (classification, opérateurs, alias de boîtier) sont isolées par version. Une exécution d'appariement lit exactement une version publiée, si bien que la version consignée sur une exécution décrit toujours les règles qu'elle a utilisées.",
            },
            {
              type: 'para',
              text: "Les versions publiées et archivées, et les règles qu'elles contiennent, ne peuvent pas être modifiées. Pour ajuster les règles, sélectionnez une ou plusieurs versions et cliquez sur « Copier vers un nouveau brouillon » (« Fusionner d'autres versions… » pour plusieurs) pour créer un nouveau brouillon, modifiez le brouillon, puis publiez-le. Un brouillon ne peut être publié que s'il contient les trois types de règles — classification, boîtier et opérateurs ; sinon la raison s'affiche sous le code de version.",
            },
            {
              type: 'table',
              head: ['Statut', 'Signification'],
              rows: [
                [
                  'Brouillon',
                  "Modifiable ; avant publication, une simulation peut comparer son effet avec la version en service. Publication possible seulement quand elle contient des règles de classification, de boîtier et d'opérateurs ; sinon la raison s'affiche sous le code de version.",
                ],
                [
                  'Publiée',
                  'Verrouillée. La version la plus récemment publiée sert aux nouvelles conversions ; les versions publiées plus anciennes restent disponibles pour la traçabilité.',
                ],
                [
                  'Archivée',
                  "Retirée. Elle ne sert plus et ne peut plus être modifiée ; elle est conservée pour l'histoire des exécutions d'appariement, et ses règles peuvent être réutilisées en la copiant vers un nouveau brouillon.",
                ],
              ],
            },
            {
              type: 'steps',
              items: [
                "Sélectionnez une ou plusieurs versions et cliquez sur « Copier vers un nouveau brouillon » (ou « Fusionner d'autres versions… ») pour créer un nouveau brouillon qui combine leurs règles.",
                'Ajustez les opérateurs dans la version en brouillon.',
                "Publiez le brouillon. Cela demande l'autorisation « Versions de règles : copie, fusion, publication, archivage » (parmi les rôles prédéfinis, seul l'administrateur système l'a).",
                "Archivez la version publiée précédente quand elle n'est plus nécessaire.",
              ],
            },
            {
              type: 'para',
              text: "Simuler avant de publier : pour savoir si un brouillon fait monter ou baisser le taux d'appariement et quelles lignes changent, cliquez sur « Lancer la simulation » dans la page de la version en brouillon (cela demande l'autorisation « Versions de règles : copie, fusion, publication, archivage » ; le bouton est grisé quand il n'y a aucune version publiée à comparer ou aucun BOM comparable). Dans la boîte de dialogue, choisissez la référence (laissez vide pour la version en service) et les échantillons : la liste d'échantillons fixe qu'un administrateur a définie dans les paramètres système (quand elle est définie, le garde-fou n'accepte que les simulations faites avec elle), les trois derniers BOM auxquels vous avez accès, ou des BOM que vous cochez vous-même (« Choisir les BOM », 20 au plus). Le calcul se fait en arrière-plan, chaque ligne avec les deux versions, et en lecture seule : aucun candidat n'est écrit, aucun résultat d'appariement n'est modifié et aucune décision de revalidation déjà prise n'est touchée. À la fin, la boîte de dialogue montre le taux d'appariement des deux côtés et son évolution, le nombre de lignes par type de différence (gagnées, perdues, premier candidat modifié, score modifié, inchangées), le verdict du garde-fou, et un lien « Différences par ligne » quand des lignes diffèrent ; chaque ligne renvoie à son BOM. La boîte de dialogue vérifie aussi les deux côtés avec les tables de vérité des clients des échantillons : combien de lignes correspondent à la table de vérité et combien d'entre elles peuvent être vérifiées, et pour la référence comme pour le brouillon combien de lignes concordent, présentent un conflit de catégorie, n'ont aucun candidat, ont un premier candidat autre que le composant attendu ou sont invérifiables. Les 50 premières lignes incohérentes sont listées (numéro de ligne, repère, ce que dit l'enregistrement de vérité et le résultat des deux côtés), et chacune renvoie à la ligne de son BOM.",
            },
            {
              type: 'para',
              text: "Chaque simulation laisse une fiche de simulation (qui l'a lancée, quand, avec quels BOM, combien de lignes, le taux d'appariement des deux côtés et le nombre de lignes par type de différence) sous « Simulations » dans le groupe « Règles » du back-office ; les différences par ligne se consultent sous « Différences par ligne », filtrées par fiche ; toutes les lignes qui ne concordent pas avec la table de vérité y figurent aussi, avec le type « Incohérence avec la table de vérité », et le numéro de ligne de chacune renvoie à la ligne de son BOM. La barre d'actions de la version en brouillon montre le verdict de la dernière simulation et si elle compte encore. Deux limites : une simulation compare au plus 5 000 lignes, les suivantes ne sont pas comparées (la boîte de dialogue le dit) ; au plus les 2 000 différences les plus graves sont conservées, ainsi qu'au plus 2 000 lignes qui ne concordent pas avec la table de vérité, tandis que les comptes exacts par type restent sur la fiche. Comptez environ 17 ms par ligne : quelques centaines de lignes prennent des secondes, la limite de 5 000 lignes environ une minute et demie. La simulation ne couvre que l'étape d'appariement : les opérateurs regex prennent effet à l'import, donc après avoir changé des opérateurs dans un brouillon, réimportez d'abord les échantillons. Copier telle quelle une version dans un brouillon peut aussi afficher « score modifié » sur quelques lignes : quand une même priorité contient plusieurs règles de classification de catégories de sortie différentes, celle qui arrive en premier dépend de l'ordre des règles dans la base, et cet ordre change à la copie.",
            },
            {
              type: 'para',
              text: "Garde-fou de simulation : un administrateur peut l'activer dans les paramètres système du back-office (« Vérifier le garde-fou de simulation avant de publier une version de règles », désactivé par défaut) et fixer la baisse autorisée (« Baisse maximale autorisée du taux d'appariement (points) », 0 par défaut : toute baisse bloque). Garde-fou activé, la publication exige une simulation qui compte encore : les règles du brouillon n'ont pas changé depuis, sa référence est la version en service, et quand une liste d'échantillons fixe est définie elle a été faite avec cette liste. Sinon, la page du brouillon indique qu'une nouvelle simulation est nécessaire. Quand le garde-fou échoue, la publication reste cliquable et la boîte de confirmation dit où ça bloque (le taux des deux côtés, le nombre de lignes qui ont perdu leur correspondance) ; si vous êtes sûr, écrivez un motif (5 caractères au moins) et passez outre. Le motif, la simulation qui a servi de base et le contournement sont enregistrés sur la version et écrits dans le journal d'audit.",
            },
            {
              type: 'note',
              text: "Les imports mono-fichier d'anciens fichiers de règles ne peuvent pas être publiés seuls ; fusionnez-les d'abord en un seul brouillon. La publication et l'archivage demandent l'autorisation « Versions de règles : copie, fusion, publication, archivage » et sont audités. Les autorisations qu'accorde un rôle se configurent par un administrateur système sous « Rôles et autorisations » dans le back-office.",
            },
          ],
        },
        {
          id: 'ug-my-rules',
          title: "4.4 Mes règles d'expressions régulières",
          blocks: [
            {
              type: 'para',
              text: "En plus de la bibliothèque d'opérateurs partagée, chaque utilisateur peut garder ses propres règles d'expressions régulières et nommer les clients auxquels elles s'appliquent. Quand cet utilisateur téléverse un BOM pour l'un de ces clients, les règles s'exécutent pendant l'analyse, avant les opérateurs partagés : chaque fois que l'extraction intégrée manque un paramètre, les règles écrites ici pour ce client sont essayées en premier.",
            },
            {
              type: 'steps',
              items: [
                "Ouvrez « Règles → Mes règles d'expressions régulières » et cliquez sur « Nouvelle règle ».",
                'Saisissez un nom contenant un mot-clé de type de paramètre (par exemple 工作温度范围), le motif et les indicateurs (flags).',
                "Collez quelques descriptions d'un BOM dans l'« Aperçu du motif » (une par ligne) et vérifiez le texte de correspondance et la valeur « Extrait à l'import ».",
                "Dépliez « Clients concernés » et cochez les clients. N'en cocher aucun vaut pour tous les clients pour lesquels vous pouvez téléverser.",
                "Les règles enregistrées s'appliquent aux nouveaux téléversements. Les BOM existants les prennent en compte après « Réanalyser » sur la page de détail du BOM.",
              ],
            },
            {
              type: 'note',
              text: "Les utilisateurs ordinaires ne peuvent choisir que des clients de leur propre portée et peuvent garder jusqu'à 50 règles. Les administrateurs et les ingénieurs composants peuvent passer sur la même page à un autre utilisateur et maintenir les règles en son nom ; les auditeurs ont un accès en lecture seule.",
            },
          ],
        },
        {
          id: 'ug-benchmark',
          title: '4.5 Benchmarks et qualité des règles',
          blocks: [
            {
              type: 'para',
              text: "La vue « Benchmarks et qualité des règles » du back-office (/admin/benchmark, elle demande l'autorisation « Ouvrir le back-office ») met sur une seule page la question « les règles sont-elles bonnes » :",
            },
            {
              type: 'list',
              items: [
                "Benchmark de référence : un ensemble verrouillé d'échantillons, vérifié à chaque exécution d'appariement — le garde-fou est « respecté » quand les résultats réels correspondent aux attentes et que le taux d'appariement n'est pas sous la référence verrouillée, sinon « non respecté ». Regardez-le avant de toucher aux règles.",
                "Niveaux de confiance et motifs de non-appariement des 15 dernières exécutions d'appariement : combien de lignes étaient de confiance élevée, moyenne et faible, et comment se répartissent les motifs de non-appariement — cela dit si le problème est « pas de correspondance » ou « une correspondance sans grande confiance ».",
                "Efficacité des règles de classification : pour chaque règle, combien de fois elle a été appliquée, combien des premiers candidats qu'elle a produits ont été confirmés à la main et combien ont été modifiés ultérieurement, trié par modifications ultérieures. Une règle au taux de modification ultérieure élevé apparie trop largement ou classe dans la mauvaise catégorie, et c'est la première chose à changer au tour suivant. « Modifié ultérieurement » ne compte que la dernière décision manuelle de chaque ligne : un rejet, une liaison manuelle vers un autre composant ou le choix d'un autre candidat comptent tous.",
              ],
            },
            {
              type: 'note',
              text: "Ces chiffres sortent du même code que la simulation avant publication et le garde-fou de référence de l'intégration continue.",
            },
          ],
        },
      ],
    },
    {
      id: 'ug-admin',
      title: '5. Administration',
      sections: [
        {
          id: 'ug-admin-jobs',
          title: "5.1 Tâches d'import",
          blocks: [
            {
              type: 'para',
              text: "Les tâches d'import sont listées dans le back-office (barre latérale : « Administration → Tâches d'import ») : chaque tâche porte un badge de statut et son motif d'échec, et se filtre par statut, type et période ; ouvrez une tâche pour la relancer. Le panneau « Import de données » au-dessus de la liste téléverse les fichiers de règles, de tables de vérité, de composants et de données de prix (pour les données de prix, choisissez d'abord le type et « Télécharger le modèle » apparaît). Une tâche en échec affiche son motif d'échec en haut de la page de détail, avec la pile d'appels repliée dessous.",
            },
            {
              type: 'para',
              text: "Un import erroné peut faire l'objet d'un retour arrière (cela demande l'autorisation « Tâches d'import : retour arrière ») : dans le back-office, ouvrez la tâche et, sous « Actions sur la tâche », cliquez sur « Effectuer le retour arrière de cet import ». Cela supprime le BOM créé par l'import avec ses lignes, ses enregistrements d'appariement et son résultat de conversion, ou la version de règles en brouillon que l'import a créée. Le fichier source est conservé. Un BOM qui a déjà des revues manuelles ne peut pas faire l'objet d'un retour arrière ; les imports de tables de vérité et de la bibliothèque de composants mettent à jour des enregistrements existants et ne peuvent pas l'être non plus, et un import de données de prix ne fait que créer, jamais modifier, il ne peut donc pas l'être davantage (si le mauvais fichier est entré, supprimez ou archivez les enregistrements dans le back-office).",
            },
            {
              type: 'para',
              text: "Les utilisateurs ordinaires suivent leurs propres téléversements sous « Tâches récentes » sur la page Conversion BOM et peuvent ouvrir le détail de la tâche depuis là. La liste complète des tâches demande les autorisations « Ouvrir le back-office » et « Tâches d'import : consultation » (parmi les rôles prédéfinis : administrateurs système, ingénieurs composants et auditeurs en lecture seule).",
            },
          ],
        },
        {
          id: 'ug-admin-users',
          title: '5.2 Utilisateurs et rôles',
          blocks: [
            {
              type: 'para',
              text: "Les comptes détenant « Utilisateurs : gestion » créent des utilisateurs, attribuent des rôles et limitent un utilisateur à des clients précis. Ce qu'un rôle peut faire et la quantité de données qu'il voit se décident par ses points d'autorisation et sa portée des données, tenus sous « Rôles et autorisations » dans le back-office — ajouter un rôle ne demande aucune modification de code. Vous ne pouvez pas désactiver ni modifier votre propre compte ici. Les changements sont écrits dans le journal d'audit.",
            },
            {
              type: 'steps',
              items: [
                'Un compte détenant « Utilisateurs : gestion » crée les comptes sous « Utilisateurs » dans le back-office et attribue les rôles.',
                "Pour les utilisateurs ordinaires, cochez les clients qu'ils peuvent consulter (la portée client détermine quels BOM et composants ils voient).",
                'Un compte peut être activé et désactivé à tout moment ; personne ne peut désactiver ni rétrograder son propre compte. Les autorisations des quatre rôles prédéfinis sont listées sous « Rôles et autorisations » dans le back-office.',
              ],
            },
          ],
        },
        {
          id: 'ug-admin-audit',
          title: "5.3 Journaux d'audit",
          blocks: [
            {
              type: 'para',
              text: 'Les opérations clés sont consignées avec leur auteur : changements de règles, revues manuelles, téléversements, exports et téléchargements, relances et réanalyses, nouvelles tentatives, et gestion des utilisateurs. Dans le back-office, filtrez par module, action, utilisateur et période ; « Système » recense les tâches en arrière-plan. Ouvrez une entrée pour comparer les données avant et après la modification, champ par champ.',
            },
            {
              type: 'note',
              text: "Les entrées d'audit ne peuvent être ni modifiées ni supprimées. Les administrateurs et les auditeurs peuvent les lire.",
            },
          ],
        },
        {
          id: 'ug-admin-ops',
          title: '5.4 Paramètres système et console de supervision',
          blocks: [
            {
              type: 'para',
              text: "Les « Paramètres système » du back-office sont la configuration unique partagée par tout le site. Toute personne pouvant ouvrir le back-office peut les lire ; les modifier demande l'autorisation « Rôles : gestion » (seul l'administrateur système parmi les rôles prédéfinis). Chaque enregistrement est audité et prend effet aussitôt : nom du site, délai de revue par défaut (utilisé pour les clients sans limite de temps ; désactivé par défaut), rétention des notifications lues, autorisation ou non de l'auto-inscription, autorisation ou non du report automatique au téléversement, activation ou non de la poussée de messagerie instantanée, l'avis de maintenance (affiché dans un bandeau sous l'en-tête de chaque page de l'atelier quand il est rempli), et les quatre réglages de maintenance des données : le délai de grâce des objets orphelins (7 jours par défaut), la récupération automatique ou non des objets orphelins par la maintenance quotidienne (désactivée par défaut), et la rétention des lignes d'outbox de tâches expédiées et des journaux de livraison Webhook livrés (30 et 90 jours par défaut ; 0 les garde pour toujours).",
            },
            {
              type: 'para',
              text: "« Supervision et diagnostics de la plateforme » sur la page d'accueil du back-office ouvre la console de supervision (/admin/ops) : version de l'application, nombre de migrations, stockage utilisé et santé des dépendances ; compteurs d'attente, d'actives, de retardées, de terminées et d'en échec pour chacune des six files (import, appariement, export, devis, notification, maintenance), plus les tâches récemment en échec — une tâche en échec peut être retentée (« Tâches d'import : nouvelle tentative ») ou supprimée (« Données : maintenance »), et chaque opération est auditée ; stockage par type de fichier ; versions de Node et PostgreSQL, connectivité Redis et stockage objet, et migrations les plus récentes. Le panneau « Capacité et multi-instances » de la console de supervision (depuis v2.36.0) affiche la limite de connexions à la base et les connexions par état, les pools par processus et l’estimation du nombre de processus, les sessions de connexion (actives / expirées) et les éléments de préparation multi-instances. Le panneau « Tendance de capacité et de sessions » de la console de supervision (depuis v2.39.0) montre les instantanés de capacité quotidiens des 14 derniers jours (le worker vérifie toutes les 5 minutes après son démarrage et enregistre une ligne au premier passage du jour) : pic d’usage des connexions, pic de sessions expirées, niveau d’alerte (80 % avertissement et 95 % critique par défaut ; seuils dans « Paramètres système ») et le détail par jour (connexions actuelles / limite, pourcentage d’usage, sessions totales et expirées, processus possibles), avec export CSV.",
            },
          {
            type: 'para',
            text: "La console d'exploitation contient aussi « Rechercher une erreur de requête par identifiant de suivi » : quand une API répond que la requête n'a pas pu être traitée, la réponse porte un identifiant de suivi (requestId dans le corps, ou l'en-tête x-request-id). Saisissez l'identifiant et cliquez sur « Rechercher » pour voir de quelle API il s'agit (méthode et chemin, sans la chaîne de requête), quand, le code de statut, le message et la pile d'appels, le compte connecté concerné et la version de l'application à ce moment ; « Tous les enregistrements » ouvre les enregistrements d'erreurs de requête du back-office (groupe Système, en lecture seule). Sous le champ, les 20 derniers enregistrements sont listés et chaque identifiant de suivi ouvre sa fiche. L'identifiant ne distingue pas les majuscules des minuscules ; un identifiant mal formé et un identifiant introuvable ont chacun une phrase d'explication. Raisons fréquentes pour lesquelles rien n'est trouvé : l'enregistrement est antérieur à la mise à niveau vers cette version, il a dépassé la période de rétention de 90 jours, ou la base de données était indisponible au moment de l'erreur et rien n'a été enregistré — le journal du serveur contient encore l'erreur sous cet identifiant. Le message et la pile d'appels de l'enregistrement sont la forme obtenue après effacement des mots de passe ; le corps de la requête, la chaîne de requête et les en-têtes ne sont pas enregistrés.",
          },
          ],
        },
        {
          id: 'ug-admin-integrations',
          title: "5.5 Console d'intégration (clés API, webhooks et connexions externes)",
          blocks: [
            {
              type: 'para',
              text: "La console d'intégration du back-office (/admin/integrations) réunit sur une page tout ce qui fait face vers l'extérieur. Toute personne pouvant ouvrir le back-office peut la consulter ; émettre et révoquer des clés et changer les quotas demande l'autorisation « Rôles : gestion » (seul l'administrateur système parmi les rôles prédéfinis), et chaque action est auditée. Les libellés de la console suivent la langue du back-office ; les noms de cette section sont ceux affichés dans le back-office en français.",
            },
            {
              type: 'table',
              head: ['Section', 'Contenu'],
              rows: [
                [
                  'Clés API',
                  "Clés émises aux programmes qui appellent l'API ouverte. Le tableau ne montre que le préfixe ; la clé complète n'est affichée qu'une seule fois, au moment de l'émission. Émettre demande un nom, des portées, une limitation par minute et un quota quotidien de conversions, et la clé peut être liée à un autre compte ; ensuite le quota quotidien se règle et la clé se révoque directement dans le tableau",
                ],
                [
                  "Utilisation de l'API",
                  "Totaux quotidiens des 7 derniers jours, requêtes par point de terminaison et détail par clé ; la colonne « Alerté aujourd'hui » du tableau des clés liste les seuils de quota dont le propriétaire de la clé a déjà été rappelé aujourd'hui. « Exporter les 30 derniers jours (CSV) » demande l'autorisation « Ouvrir le back-office »",
                ],
                [
                  'Abonnements Webhook sortants',
                  "Abonnements aux événements de fin de tâche, de fin d'export, de synchronisation externe et autres. L'envoi de test n'expédie une charge de test qu'à l'abonnement testé seul, et le bouton affiche aussitôt s'il a été livré ; il est refusé tant que l'abonnement est désactivé",
                ],
                [
                  'Livraisons récentes',
                  "Statut, code d'état HTTP, tentatives et durée de chaque livraison ; les échecs peuvent être rejoués un par un ou en lot",
                ],
                [
                  'Connexions aux systèmes externes',
                  "Connexions Odoo PLM / Jira / Confluence. Seul le nom de la variable d'environnement contenant les identifiants est stocké, jamais le secret ; le test de connectivité s'authentifie réellement une fois en mode live",
                ],
                [
                  'Registre de traçabilité bidirectionnel',
                  "La correspondance et le résultat de chaque synchronisation entre un BOM interne et un enregistrement d'un système externe",
                ],
              ],
            },
            {
              type: 'para',
              text: "Le haut de la page renvoie à la spécification OpenAPI, à la gestion des connexions, à la gestion des abonnements et à la console de supervision, et montre la santé des connexions externes sur les dernières 24 heures. Les propriétaires de clés voient leur propre utilisation sous « Mon utilisation de l'API » sur la page Sécurité du compte. Le quota quotidien de conversions ne compte que les points de terminaison de conversion : quand l'utilisation atteint les seuils d'alerte (80 % et 100 % par défaut), le propriétaire reçoit une notification dans l'application et un e-mail ; une fois le quota épuisé, les points de terminaison de conversion répondent 429 (Retry-After porte les secondes jusqu'à la réinitialisation du quota) et se rétablissent le jour calendaire suivant.",
            },
          ],
        },
        {
          id: 'ug-admin-maintenance',
          title: '5.6 Maintenance des données',
          blocks: [
            {
              type: 'para',
              text: "La « Maintenance des données » de la page d'accueil du back-office rapproche le stockage objet du registre des fichiers stockés : une vue d'ensemble du stockage (nombres d'objets et d'enregistrements du registre et octets, nombres d'objets orphelins et d'objets manquants), et après « Analyser maintenant » les statistiques par type de fichier, les 20 plus grands objets orphelins, et les enregistrements dont l'objet manque ou dont la taille ne correspond pas. Consulter les résultats comme lancer une exécution demande l'autorisation « Données : maintenance » (Administrateur système et Ingénieur composants parmi les rôles prédéfinis).",
            },
            {
              type: 'note',
              text: "La récupération des objets orphelins est irréversible : le bouton n'apparaît que s'il y a quelque chose à récupérer, et il ouvre un dialogue de confirmation qui indique combien d'objets et combien d'octets seront supprimés avant que quoi que ce soit ne démarre. Seuls les objets au-delà du délai de grâce et qu'aucun fichier stocké ne référence sont supprimés. « Purger maintenant » ne supprime que les lignes d'outbox de tâches expédiées, les journaux de livraison Webhook livrés, les exécutions de maintenance terminées depuis 90 jours et les enregistrements d'erreurs de requête de plus de 90 jours ; les journaux d'audit, les candidats, les décisions manuelles et les tâches d'import ne sont jamais purgés. Les sessions de connexion expirées (au-delà de expires_at) sont supprimées lors de la même purge (purgées à l’expiration, hors paramètres système).",
            },
            {
              type: 'para',
              text: "Analyses, récupérations et purges s'exécutent comme tâches en arrière-plan ; la page ne fait que les lancer et se rafraîchit toutes les 3 secondes tant que des exécutions sont en file ou en cours. Il y a aussi une exécution automatique chaque jour à 03:30 (rapprochement, récupération ou non selon les réglages, purge selon la rétention), et une entrée d'audit n'est écrite que si quelque chose a vraiment été supprimé.",
            },
          ],
        },
      ],
    },
    {
      id: 'ug-ref',
      title: '6. Référence',
      sections: [
        {
          id: 'ug-faq',
          title: '6.1 FAQ',
          blocks: [
            {
              type: 'table',
              head: ['Question', 'Quoi faire'],
              rows: [
                [
                  'Un BOM a beaucoup de lignes sans candidats',
                  'Liez les composants à la main, entretenez la table de vérité du client, ou importez davantage de règles de boîtier et de classification et publiez une nouvelle version.',
                ],
                [
                  'Une conversion est terminée mais des lignes sont invisibles',
                  'Utilisez le paginateur sous le tableau ou le filtre de statut ; les grands BOM montrent 100 lignes par page.',
                ],
                [
                  'La publication est désactivée',
                  "Le brouillon manque d'un des trois types de règles ; la raison s'affiche sous le code de version. Fusionnez avec une autre version pour le compléter.",
                ],
                [
                  "Les boutons sont désactivés après la publication d'une version",
                  'Les versions publiées sont verrouillées. Copiez la version vers un nouveau brouillon et modifiez le brouillon.',
                ],
                [
                  "Je ne peux pas ouvrir une page d'administration",
                  'Le rôle ne le permet pas ; demandez à un administrateur système.',
                ],
                [
                  'Le mot de passe était bon mais un autre code est demandé',
                  "Le compte a la vérification en deux étapes activée : saisissez le code à 6 chiffres de l'application d'authentification ou un code de secours. Téléphone perdu : demandez à un administrateur détenant « Utilisateurs : gestion » de la désactiver dans le back-office, voir « Sécurité du compte »",
                ],
                [
                  "« Profil d'appariement préféré » ou « Substituts à réviser en priorité » semble sans effet",
                  "Les deux s'appliquent, chacun avec une condition préalable. Le profil d'appariement préféré ne vaut que lorsqu'aucun profil d'appariement n'est donné explicitement : si l'on en choisit un sur la page de téléversement, lié par le profil de conversion ou choisi à la relance, c'est celui-là qui sert - pour que la préférence s'applique, laissez le profil d'appariement sur « profil / par défaut ». « Substituts à réviser en priorité » ne change pas les résultats d'appariement ; il change la revue : confirmer un substitut demande d'abord un motif écrit, et les confirmations en lot ou en un clic sans motif laissent les lignes à substitut à un traitement ligne par ligne. Pour empêcher la recommandation de substituts, utilisez PN fabricant strict",
                ],
                [
                  "La page de détail du BOM n'a pas de boutons « Envoyer vers Odoo » ou « Synchroniser Jira »",
                  "Le client n'a pas de connexion externe active, ou le compte manque de l'autorisation « BOM : export » (alors seuls les badges de traçabilité existants sont affichés)",
                ],
                [
                  "La synchronisation automatique n'a pas tourné",
                  'Vérifiez que « Synchronisation automatique après conversion » est activée pour la connexion, que la connexion est active et que le Worker tourne ; le résultat est sur le panneau de synchronisation de la page de détail de la tâche',
                ],
                [
                  "Le rapport planifié n'a pas été envoyé à l'heure",
                  "Vérifiez d'abord que le Worker tourne (les rapports planifiés sont envoyés par le Worker), puis si le fournisseur d'e-mail est encore en mock",
                ],
                [
                  'Les rapports ne montrent que des zéros',
                  "Le compte n'a aucune portée client, ou il n'y a vraiment pas de données dans la fenêtre ; essayez une fenêtre de temps plus large",
                ],
                [
                  "Les dates du tableau par jour sont décalées d'un jour",
                  "Les dates sont groupées en UTC, si bien qu'une conversion après 20:00 heure de Pékin compte pour le lendemain",
                ],
                [
                  'Je veux soumettre une demande de modification de composant',
                  "« Nouvelle demande » sur l'onglet Demandes de modification de la page de gouvernance des données composants, ou « Demander une modification » / « Demander la désactivation » dans l'en-tête de la page de détail du composant ; une autre personne détenant « Composants : modification » tranche",
                ],
                [
                  "La valeur « avant » d'une demande approuvée n'est pas celle vue au moment de la soumission",
                  "« avant » est la valeur du composant au moment de l'approbation : si quelqu'un a modifié le champ directement entre-temps (ou si une autre demande a été approuvée d'abord), c'est la valeur modifiée qui est enregistrée. Les demandes approuvées avant la mise à niveau n'ont pas enregistré les valeurs d'avant modification et montrent les valeurs proposées seulement ; consultez le composant dans le journal d'audit pour leurs valeurs antérieures",
                ],
                [
                  'Un appel API renvoie 429',
                  "La limitation par minute de la clé ou son quota quotidien de conversions a été dépassé : retentez plus tard (le quota quotidien se réinitialise avec le jour calendaire du fuseau des statistiques) ; demandez à un administrateur d'augmenter le quota dans la console d'intégration",
                ],
                [
                  'Un BOM fusionné ou scindé peut-il être réanalysé',
                  "Non : il n'a pas de fichier source propre. Pour la traçabilité, consultez les informations d'origine conservées sur le nouveau BOM",
                ],
              ],
            },
          ],
        },
        {
          id: 'ug-glossary',
          title: '6.2 Glossaire',
          blocks: [
            {
              type: 'table',
              head: ['Terme', 'Signification'],
              rows: [
                ['BOM', 'Nomenclature : la liste de composants livrée par un client.'],
                ['Candidat', 'Un composant de la bibliothèque proposé pour une ligne de BOM.'],
                [
                  'Revue manuelle',
                  "Un ingénieur confirmant, rejetant ou liant le composant d'une ligne.",
                ],
                [
                  'Version de règles',
                  "Un ensemble versionné de règles de classification, d'alias de boîtier et d'opérateurs.",
                ],
                [
                  'Table de vérité',
                  'Les mappages confirmés repères → catégorie / boîtier, par client.',
                ],
                [
                  'Opérateur',
                  "Une expression régulière qui extrait un paramètre d'une description.",
                ],
                ['Staging', "Les lignes d'un import vérifiées mais pas encore validées."],
                ["Journal d'audit", 'Un registre en ajout seul de qui a fait quoi et quand.'],
                [
                  'Projet',
                  'Un groupe de BOM sous un même client (un modèle ou un projet) ; un projet a plusieurs révisions et peut regrouper, filtrer et comparer ses deux dernières',
                ],
                [
                  'Approbation à quatre yeux',
                  "Une seconde personne doit approuver avant livraison quand le client l'exige ; jusque-là, export, téléchargement et paquets de livraison sont bloqués",
                ],
                [
                  'Paquet de livraison',
                  "Le classeur de trois feuilles généré sur la page de détail du BOM (résultat de livraison, rapport de qualité d'appariement, liste des non appariés et des composants à réapprovisionner) ; chaque génération ajoute une ligne au registre des livraisons",
                ],
                [
                  "Modèle d'export",
                  "Une configuration de colonnes et feuilles d'export personnalisées, tenue dans le concepteur visuel",
                ],
                [
                  'Profil de conversion',
                  "Regroupe un profil d'import, un profil d'appariement et un modèle d'export pour pouvoir les appliquer en un clic au téléversement",
                ],
                [
                  'Webhook',
                  "La requête HTTP qu'AutoBOM pousse à un abonné quand un événement se produit, signée avec HMAC-SHA256",
                ],
                [
                  'Clé API',
                  "L'identifiant pour appeler l'API ouverte, portant des portées, une limitation par minute et un quota quotidien de conversions",
                ],
              ],
            },
          ],
        },
      ],
    },
  ],
}
