import { useEffect, useRef, useState } from "react";
import { Coins } from "lucide-react";
import {
  api, type Account, type BackupFile, type DbLocation, type LlmPrice,
  type LlmSettings, type LlmUsageSummary,
  type OpponentClosedReport, type OpponentWatchStatus,
  type PurgeStatus, type ReferencePool, type ReferenceStatus,
  type SettingsTestResult,
} from "@/lib/api";
import { StatTile } from "@/components/StatTile";
import { useActivity } from "@/components/ActivityIndicator";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Segmented } from "@/components/Segmented";
import { SiteIcon, type Site } from "@/components/SiteIcon";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { registerFr, useLang, useLocale, useT } from "@/lib/i18n";
import { formatDateTime } from "@/lib/date";
import { usePersistentState } from "@/lib/store";

registerFr({
  "Settings": "Réglages",
  "Everything about the app and your data — account, language, explanations, coach model, storage, fair-play reference pool, opponent accounts, backups and the database. Each section is one card; jump straight to it from the menu.":
    "Tout ce qui concerne l’application et vos données — compte, langue, explications, modèle du coach, stockage, pool de référence fair-play, comptes adverses, sauvegardes et base de données. Chaque rubrique est une carte ; le menu y amène directement.",
  "Reference pool — fair-play baseline": "Pool de référence — base fair-play",
  "The fair-play verdicts compare every game against a reference pool: your own analyzed games plus a Lichess open-database sample (500 games per 200-Elo band from 400 up, rapid/blitz, bots excluded). It is additive — removing the sample never touches your games.":
    "Les verdicts fair-play comparent chaque partie à un pool de référence : vos propres parties analysées plus un échantillon de la base ouverte Lichess (500 parties par bande de 200 Elo dès 400, rapides/blitz, bots exclus). C’est additif — retirer l’échantillon ne touche jamais à vos parties.",
  "Build the Lichess sample": "Construire l’échantillon Lichess",
  "Update the Lichess sample": "Mettre à jour l’échantillon Lichess",
  "Building the sample…": "Construction de l’échantillon…",
  "Sample: {month} · {perBand} games per band": "Échantillon : {month} · {perBand} parties par bande",
  "Legacy sample — rebuild it to reach {target} games per band": "Échantillon hérité — reconstruisez-le pour atteindre {target} parties par bande",
  "Sample is incomplete ({perBand} of {target} games per band)": "Échantillon incomplet ({perBand} sur {target} parties par bande)",
  "Sample is older than {days} days — update it to follow the latest Lichess dump": "Échantillon de plus de {days} jours — mettez-le à jour pour suivre le dernier dump Lichess",
  "Sample age is unknown — update it to follow the latest Lichess dump": "Âge de l’échantillon inconnu — mettez-le à jour pour suivre le dernier dump Lichess",
  "Build failed: {error}": "Échec de la construction : {error}",
  "Reference sample updated": "Échantillon de référence mis à jour",
  "Building in the background — progress: {message}": "Construction en arrière-plan — progression : {message}",
  "{games} analyzed games": "{games} parties analysées",
  "{n} from the Lichess sample": "{n} issues de l’échantillon Lichess",
  "{n} reference game(s) removed": "{n} partie(s) de référence supprimée(s)",
  "Confirm — remove {n} reference games": "Confirmer — supprimer {n} parties de référence",
  "Remove the Lichess sample": "Retirer l’échantillon Lichess",
  "removing…": "suppression…",
  "Opponent accounts — status watch": "Comptes adverses — veille de statut",
  "Check opponent accounts automatically": "Vérifier automatiquement les comptes adverses",
  "One request per opponent handle on each site — the same polite delays as a game sync — then the accounts of your games get a badge (closed / gone) and the games list gets an opp filter. Save first to activate. Off by default.":
    "Une requête par pseudo adverse sur chaque site — mêmes délais polis qu’une synchro de parties — puis les comptes de vos parties reçoivent un badge (fermé / disparu) et la liste des parties gagne un filtre intégrité. Enregistrez d’abord pour activer. Désactivé par défaut.",
  "1–720. 168 = once a week. Timer restarts on every check, manual run included.":
    "1–720. 168 = une fois par semaine. Le minuteur repart à chaque vérification, y compris le déclenchement manuel.",
  "Check accounts now": "Vérifier les comptes maintenant",
  "checking every opponent account… a few minutes": "vérification de chaque compte adverse… quelques minutes",
  "Fetch flags": "Récupérer les drapeaux",
  "fetching flags…": "récupération des drapeaux…",
  "fetching country flags — one profile read per opponent…":
    "récupération des drapeaux — une lecture de profil par adversaire…",
  "{known} of {total} opponents have a country flag":
    "{known} sur {total} adversaires ont un drapeau de pays",
  "sweep failed: {error}": "vérification échouée : {error}",
  "last check {when}": "dernière vérification {when}",
  "the full report — closed/gone accounts and the games you played against them — is on the opponents tab":
    "le compte rendu complet — comptes fermés / disparus et les parties jouées contre eux — est dans l’onglet Adversaires.",
  "Database backups": "Sauvegardes de la base",
  "Back the database up automatically": "Sauvegarder la base automatiquement",
  "One verified snapshot per period in the backups/ folder next to the database — the newest ones are kept, older ones pruned. Save first to activate. Off by default.":
    "Une copie vérifiée par période dans le dossier backups/ à côté de la base — les plus récentes sont gardées, les anciennes supprimées. Enregistrez d’abord pour activer. Désactivé par défaut.",
  "1–720. 168 = once a week. Timer restarts on every backup, manual run included.":
    "1–720. 168 = une fois par semaine. Le minuteur repart à chaque sauvegarde, y compris le déclenchement manuel.",
  "Snapshots kept": "Copies conservées",
  "1–100": "1–100",
  "{n} game(s)": "{n} partie(s)",
  "Back up now": "Sauvegarder maintenant",
  "backing up…": "sauvegarde…",
  "snapshot saved — {name} ({mb} MB, {n} games)": "copie enregistrée — {name} ({mb} Mo, {n} partie(s))",
  " — {count} old backup(s) pruned": " — {count} sauvegarde(s) ancienne(s) supprimée(s)",
  "{count} backup(s) on disk": "{count} sauvegarde(s) sur disque",
  "no backup yet — run one now or turn on the weekly backup": "aucune sauvegarde — lancez-en une ou activez la sauvegarde hebdomadaire",
  "delete backup {name}?": "supprimer la sauvegarde {name} ?",
  "deleted {name}": "{name} supprimée",
  "download": "télécharger",
  "delete": "supprimer",
  "A snapshot is a complete verified copy of everything (games, analysis, settings). Restore = stop the app, copy the snapshot over the live database file (the path on the Database card), start again.":
    "Une copie est un double complet et vérifié de tout (parties, analyses, réglages). Restaurer = arrêter l’application, remplacer le fichier de la base (chemin sur la carte Base) par la copie, puis redémarrer.",
  "{n} opponent account(s) on record": "{n} compte(s) adverse(s) enregistré(s)",
  "Neither site publishes a “flagged as cheater” state — what is detectable: closed (banned or closed by hand, chess.com says so), gone (deleted — a renamed chess.com handle is re-checked under its new name first), and last-seen timestamps. “unknown” = a network failure, never counted as closed.":
    "Aucun site ne publie d’état « signalé comme tricheur » — ce qui est détectable : fermé (banni ou fermé à la main, chess.com l’indique), disparu (supprimé — un pseudo chess.com renommé est d’abord revérifié sous son nouveau nom), et les dates de dernière connexion. « inconnu » = un échec réseau, jamais compté comme fermé.",
  "Which model writes the coach debriefs, moment explanations and reports. Saved in the database and used on the next call — no restart. Resolution per field: saved value > environment variable (CHESSSTATS_LLM_URL / _LLM_MODEL) > built-in default.":
    "Quel modèle écrit les bilans du coach, les explications de moment et les rapports. Enregistré en base et utilisé au prochain appel — sans redémarrage. Résolution par champ : valeur enregistrée > variable d’environnement (CHESSSTATS_LLM_URL / _LLM_MODEL) > valeur par défaut.",
  "Chat model": "Modèle de chat",
  "Base URL": "URL de base",
  "No trailing slash needed. Ollama: http://localhost:11434/v1 (OpenAI format) or http://localhost:11434 (ollama format). LM Studio: http://localhost:1234/v1.":
    "Pas de slash final nécessaire. Ollama : http://localhost:11434/v1 (format OpenAI) ou http://localhost:11434 (format ollama). LM Studio : http://localhost:1234/v1.",
  "Model name": "Nom du modèle",
  "Exactly as the server knows it, e.g. qwen3.8-flash-next-iq3_s or llama3.1:8b.":
    "Exactement tel que le serveur le connaît, p. ex. qwen3.8-flash-next-iq3_s ou llama3.1:8b.",
  "API format": "Format d’API",
  "openai works for llama.cpp, LM Studio and Ollama’s /v1 shim. Pick ollama only when pointing at bare Ollama without /v1.":
    "openai fonctionne avec llama.cpp, LM Studio et le shim /v1 d’Ollama. Choisissez ollama uniquement en pointant vers Ollama nu, sans /v1.",
  "API key": "Clé d’API",
  "not set": "non définie",
  "Sent as Authorization: Bearer <key> when set. Local servers usually need none; stored plaintext in the local DB.":
    "Envoyée en Authorization: Bearer <key> si définie. Les serveurs locaux n’en ont généralement pas besoin ; stockée en clair dans la base locale.",
  Temperature: "Température",
  "0–2. Lower = more deterministic.": "0–2. Plus bas = plus déterministe.",
  "Max tokens": "Jetons max",
  "64–32000. Reports override this (3400); reasoning models spend tokens on thinking.":
    "64–32000. Les rapports forcent cette valeur (3400) ; les modèles à raisonnement dépensent des jetons en réflexion.",
  "Timeout (s)": "Délai (s)",
  "5–600. Slow local models need more.": "5–600. Les modèles locaux lents demandent plus.",
  "Embeddings (Patterns page)": "Plongements (page Habitudes)",
  "Embed URL": "URL des plongements",
  "llama.cpp: http://localhost:8081/v1/embeddings — Ollama: http://localhost:11434/api/embed. Empty disables embeddings.":
    "llama.cpp : http://localhost:8081/v1/embeddings — Ollama : http://localhost:11434/api/embed. Vide désactive les plongements.",
  "Embed model": "Modèle de plongement",
  "Vector cache is keyed by this name.": "Le cache de vecteurs est indexé par ce nom.",
  "Changing the embed model re-embeds every position on the next refresh (minutes with a local server); old vectors are kept but unused.":
    "Changer le modèle de plongement recalcule toutes les positions au prochain rafraîchissement (quelques minutes avec un serveur local) ; les anciens vecteurs sont conservés mais inutilisés.",
  "Automatic sync": "Synchronisation automatique",
  "moving the database…": "déplacement de la base…",
  "creating a new database…": "création d’une nouvelle base…",
  "database ready": "base prête",
  "running the storage sweep…": "nettoyage du stockage en cours…",
  "storage sweep done": "nettoyage du stockage terminé",
  "deleting account data…": "suppression des données du compte…",
  "account data deleted": "données du compte supprimées",
  "creating a backup…": "création d’une sauvegarde…",
  "backup saved": "sauvegarde enregistrée",
  "testing the model connection…": "test de la connexion au modèle…",
  "connection test finished": "test de connexion terminé",
  "removing the reference sample…": "suppression de l’échantillon de référence…",
  "reference sample removed": "échantillon de référence supprimé",
  "Fetch + analyze new games automatically": "Récupérer et analyser les nouvelles parties automatiquement",
  "Interval (hours)": "Intervalle (heures)",
  "1–168. Timer restarts on every sync, manual refresh included.":
    "1–168. Le minuteur repart à chaque synchronisation, rafraîchissement manuel compris.",
  "The server checks every minute and runs the same fetch + engine analysis as the refresh button. Takes effect without a restart. Applies to this session only — each account syncs on its own schedule.":
    "Le serveur vérifie chaque minute et lance la même récupération + analyse moteur que le bouton actualiser. Effectif sans redémarrage. Ne s’applique qu’à cette session — chaque compte se synchronise à son propre rythme.",
  "Auto-coach (most recent games)": "Auto-coach (parties les plus récentes)",
  "0–10000. 0 turns the auto-coach off.": "0–10000. 0 désactive l’auto-coach.",
  "Every sync analyzes all new games locally (engine — free, fast), but the AI coach is only paid for the most recent ones: after each sync, debrief + moment explanations are generated for up to N new games, newest first. A first bulk import of thousands of games never queues thousands of debriefs — statistics, journey and drills cover everything regardless. The endpoint is probed once before the queue starts; unreachable means the sync stays complete, the queue is skipped. Older games keep the per-game Debrief button in the viewer, and the rest can be caught up with a raise of N. What is needed: the chat model configured and tested in the card above.":
    "Chaque synchro analyse toutes les nouvelles parties localement (moteur — gratuit, rapide), mais le coach IA n’est payé que pour les plus récentes : après chaque synchro, bilan + explications des moments sont générés pour les N dernières nouvelles parties, les plus récentes d’abord. Un premier import massif de milliers de parties ne met jamais des milliers de bilans en file — statistiques, parcours et drills couvrent tout, quoi qu’il arrive. Le point d’accès est sondé une fois avant le lancement de la file ; s’il est injoignable, la synchro reste complète et la file est sautée. Les parties plus anciennes gardent le bouton Debrief dans la visionneuse, et la différence se rattrape en relevant N. Ce qu’il faut : le modèle de chat configuré et testé dans la carte ci-dessus.",
  "saving…": "enregistrement…",
  saved: "enregistré",
  "Test connection": "Tester la connexion",
  "testing…": "test en cours…",
  Chat: "Chat",
  "Chat:": "Chat :",
  Embeddings: "Plongements",
  "Embeddings:": "Plongements :",
  disabled: "désactivés",
  ok: "ok",
  "ok — {model} @ {url} in {ms} ms": "ok — {model} @ {url} en {ms} ms",
  "Tests run against the saved settings — save first if you just edited.":
    "Les tests utilisent les réglages enregistrés — enregistrez d’abord si vous venez de modifier.",
  "from environment": "depuis l’environnement",
  // language card
  "Language": "Langue",
  "Interface & coach: English / Français": "Interface & coach : English / Français",
  "One switch for both: menus, buttons and explainer panels, and the language the coach writes in (debriefs, moment explanations, reports, chat). Text generated earlier stays in the language it was written in — switching regenerates it on the next visit to a game. Chat replies follow the language you write in first. This choice belongs to the signed-in account; each other session keeps its own.":
    "Un seul réglage pour les deux : menus, boutons et panneaux explicatifs, et la langue dans laquelle le coach écrit (bilans, explications de moment, rapports, chat). Les textes déjà générés restent dans leur langue — en changer les régénère à la prochaine visite d’une partie. Le chat répond d’abord dans la langue où vous écrivez. Ce choix appartient au compte connecté ; chaque autre session garde le sien.",
  // account card
  "This account": "Ce compte",
  "{user} — the handle you signed in with. Either linked handle opens the same library.":
    "{user} — le pseudo avec lequel vous êtes connecté. Les deux pseudos liés ouvrent la même bibliothèque.",
  "chess.com handle": "pseudo chess.com",
  "lichess handle": "pseudo lichess",
  "not linked": "non lié",
  "linked {games} game{plural}": "lié · {games} partie{plural}",
  "Unlinking removes the login handle; the imported games stay with the session.":
    "Délier retire le pseudo de connexion ; les parties importées restent dans la session.",
  "unlink": "délier",
  "link a lichess username…": "lier un pseudo lichess…",
  "lichess username for this session": "pseudo lichess de cette session",
  "link a chess.com username…": "lier un pseudo chess.com…",
  "chess.com username for this session": "pseudo chess.com de cette session",
  "checking…": "vérification…",
  link: "lier",
  cancel: "annuler",
  "Model, language and sync settings below belong to the signed-in account — each session has its own. Embeddings and storage are server-wide (one shared model and database).":
    "Les réglages du modèle, de la langue et de la synchronisation ci-dessous appartiennent au compte connecté — chaque session a les siens. Les plongements et le stockage sont communs au serveur (un seul modèle et une seule base).",
  Database: "Base de données",
  "loading…": "chargement…",
  "New path": "Nouveau chemin",
  "Absolute path on the machine running the server (start with / or ~), ending in .db. Parent folders are created; an existing file there is never overwritten.":
    "Chemin absolu sur la machine qui exécute le serveur (commençant par / ou ~), finissant par .db. Les dossiers parents sont créés ; un fichier existant n’est jamais écrasé.",
  "on change": "au changement",
  "move data here": "déplacer les données ici",
  "copy the current database (games, analyses, favorites, drills) to the new path — the recommended choice":
    "copier la base actuelle (parties, analyses, favoris, entraînements) vers le nouveau chemin — le choix recommandé",
  "start a new database": "créer une nouvelle base",
  "empty database at the new path — the old one stays on disk untouched":
    "base vide au nouveau chemin — l’ancienne reste sur disque, intacte",
  "applying…": "application…",
  "Move database": "Déplacer la base",
  "Create new database": "Créer une nouvelle base",
  "moved — {games} games now at {path}. The old file stays on disk as a backup; delete it when you are sure.":
    "déplacé — {games} parties désormais à {path}. L’ancien fichier reste sur disque en sauvegarde ; supprimez-le quand vous êtes sûr.",
  "new empty database now at {path}. The old one stays where it was (the redirect follows it: set it back by pointing this field at it… after deleting its .location sidecar).":
    "nouvelle base vide à {path}. L’ancienne est restée en place (la redirection la suit : remettez-la en pointant ce champ vers elle… après avoir supprimé son fichier .location).",
  "Takes effect immediately — no restart. A consistent snapshot is copied (VACUUM INTO), verified against the live game count, then the server switches over and leaves a redirect at the old path so the usual startup command keeps finding the data. The old file is never deleted: clean it up yourself once you are happy. Moving is blocked while a sync/analysis job is running.":
    "Effectif immédiatement — sans redémarrage. Un instantané cohérent est copié (VACUUM INTO), vérifié contre le nombre de parties en direct, puis le serveur bascule et laisse une redirection à l’ancien chemin pour que la commande de démarrage habituelle retrouve les données. L’ancien fichier n’est jamais supprimé : faites le ménage vous-même une fois satisfait. Le déplacement est bloqué pendant qu’un job de synchronisation/analyse tourne.",
  "the server was started pointing at": "le serveur avait été lancé sur",
  "a redirect there follows this file": "une redirection là-bas suit ce fichier",
  "Storage — retention": "Stockage — rétention",
  "1 month": "1 mois", "3 months": "3 mois", "6 months": "6 mois",
  "1 year": "1 an", "2 years": "2 ans", "3 years": "3 ans",
  "Games, moves and engine analysis always stay — only what the server regenerates itself is shed past this window. The sweep runs once a day; Save first to activate. Off by default.":
    "Les parties, les coups et l’analyse moteur restent toujours — seul ce que le serveur régénère lui-même est supprimé au-delà de cette fenêtre. Le ménage s’exécute une fois par jour ; enregistrez d’abord pour activer. Désactivé par défaut.",
  "Delete AI coach text": "Supprimer le texte du coach IA",
  "Moment explanations, the debrief and each game’s coach chat of older games. The game page regenerates them on demand.":
    "Explications de moment, bilan et chat du coach des parties anciennes. La page de partie les régénère à la demande.",
  "{count} game(s) due.": "{count} partie(s) à traiter.",
  "Delete position embeddings": "Supprimer les plongements de position",
  "The Patterns page cache — by far the heaviest table. Only positions seen exclusively in older games go; the next refresh re-embeds anything inside the window (Patterns then describes recent history). Vectors of superseded embedding models are always swept too.":
    "Le cache de la page Habitudes — de loin la table la plus lourde. Seules les positions vues exclusivement dans les parties anciennes partent ; le prochain rafraîchissement recalcule tout ce qui est dans la fenêtre (Habitudes décrit alors l’historique récent). Les vecteurs des modèles de plongement remplacés sont aussi toujours balayés.",
  "{count} row(s) due.": "{count} ligne(s) à traiter.",
  "sweeping…": "ménage en cours…",
  "Run sweep now": "Lancer le ménage maintenant",
  "last sweep {when}": "dernier ménage {when}",
  "Delete {parts} older than {days} days? The games themselves stay, and both caches regenerate: text on the game page, embeddings on the next refresh.":
    "Supprimer {parts} de plus de {days} jours ? Les parties elles-mêmes restent, et les deux caches se régénèrent : le texte sur la page de partie, les plongements au prochain rafraîchissement.",
  "the AI coach text (moment explanations, debrief, chat) of {count} game{plural}":
    "le texte du coach IA (explications de moment, bilan, chat) de {count} partie{plural}",
  "{count} cached position embeddings{stale}":
    "{count} plongements de position en cache{stale}",
  " (including {count} rows of superseded embedding models)":
    " (dont {count} lignes de modèles de plongement remplacés)",
  "coach notes on {count} game{plural}": "notes du coach sur {count} partie{plural}",
  "embeddings of {count} position{plural}": "plongements de {count} position{plural}",
  "{count} superseded-model vector row{plural}": "{count} ligne{plural} de vecteurs de modèles remplacés",
  "cleared {bits} — {mb} MB back on disk{deferred}":
    "nettoyé {bits} — {mb} Mo récupérés sur disque{deferred}",
  "cleared {bits}": "nettoyé {bits}",
  " (compact deferred: {err})": " (compaction reportée : {err})",
  "nothing older than the window to clear": "rien de plus ancien que la fenêtre à nettoyer",
  " and ": " et ",
  "Danger zone": "Zone sensible",
  "Erases EVERY game, move, engine analysis, coach text, chat, drill, visit, favourite and rating linked to {user} — on every site where this account plays (chess.com, lichess…). Data belonging to another login is untouched. The login stays (a re-sync can rebuild it). Blocked while a sync runs. No undo.":
    "Efface TOUTES les parties, coups, analyses moteur, textes du coach, chats, drills, visites, favoris et classements liés à {user} — sur chaque site où ce compte joue (chess.com, lichess…). Les données d'un autre identifiant ne sont pas touchées. La connexion reste (une synchro peut la reconstruire). Bloqué tant qu'une synchro tourne. Aucun retour en arrière.",
  "Also erase this account's settings (LLM, language, sync schedules)": "Effacer aussi les réglages de ce compte (LLM, langue, horaires de synchro)",
  "Type {word} to confirm": "Saisissez {word} pour confirmer",
  "Delete {user}'s data": "Supprimer les données de {user}",
  "deleting…": "suppression…",
  "{n} game{plural} of {user} deleted": "{n} partie{plural} de {user} supprimée{plural}",
  " Settings erased too.": " Réglages du compte effacés aussi.",
  "Profile name": "Nom du profil",
  rename: "renommer",
  "{user} — your profile. Linked handles below open the same library.":
    "{user} — votre profil. Les identifiants liés ci-dessous ouvrent la même bibliothèque.",
  "Explanations": "Explications",
  "Show \"how to read this\" panels": "Afficher les panneaux « comment lire ceci »",
  "The collapsible notes under cards and charts — how each number is produced. Uncheck to hide them everywhere.":
    "Les notes repliables sous les cartes et les graphiques — comment chaque nombre est produit. Décochez pour les masquer partout.",
  "unsaved changes": "modifications non enregistrées",
  "Settings sections": "Rubriques des réglages",
  Account: "Compte",
  Storage: "Stockage",
  "Reference pool": "Pool de référence",
  "Opponent accounts": "Comptes adverses",
  "LLM usage": "Usage LLM",
  "Pricing (per 1M tokens, USD)": "Tarifs (par million de tokens, USD)",
  "today": "aujourd’hui",
  "7 days": "7 jours",
  "30 days": "30 jours",
  "all time": "depuis le début",
  "calls": "appels",
  "tokens": "tokens",
  "reasoning": "raisonnement",
  "Input (cache miss)": "Entrée (hors cache)",
  "Input (cache hit)": "Entrée (cache)",
  "Output": "Sortie",
  "Peak multiplier (×)": "Multiplicateur heures de pointe (×)",
  "$ per 1M prompt tokens, uncached.": "$ par million de tokens d’entrée hors cache.",
  "$ per 1M cached prompt tokens.": "$ par million de tokens d’entrée en cache.",
  "$ per 1M completion tokens (reasoning included).": "$ par million de tokens de sortie (raisonnement inclus).",
  "2 for DeepSeek: peak hours 01:00–04:00 & 06:00–10:00 UTC, Mon–Fri. 1 = no peak pricing.":
    "2 pour DeepSeek : heures de pointe 01:00–04:00 et 06:00–10:00 UTC, lun–ven. 1 = pas de tarif de pointe.",
  "reset to defaults": "réinitialiser aux valeurs par défaut",
  "Costs are estimated at read time from the token counts every call reports — editing a price re-values past usage. Empty fields show the built-in defaults (DeepSeek’s current prices for deepseek-flash / deepseek-v4-pro); a model with no price counts tokens but no cost (local servers).":
    "Les coûts sont estimés à la lecture à partir des tokens que chaque appel rapporte — modifier un tarif revalorise l’historique. Les champs vides affichent les valeurs par défaut (tarifs actuels DeepSeek pour deepseek-flash / deepseek-v4-pro) ; un modèle sans tarif compte ses tokens sans coût (serveurs locaux).",
  "No price known for {model} — enter prices above to estimate its cost. Local models cost nothing.":
    "Aucun tarif connu pour {model} — saisissez ses tarifs ci-dessus pour estimer son coût. Les modèles locaux ne coûtent rien.",
  "Every prompt, retry and reasoning token is recorded when the model answers. Tokens before 2026-12-18 were not recorded and are not counted.":
    "Chaque token d’entrée, de nouvelle tentative et de raisonnement est enregistré quand le modèle répond. Les tokens antérieurs au 2026-12-18 n’ont pas été enregistrés et ne sont pas comptés.",
  "moment": "moment",
  "debrief": "bilan",
  "report": "rapport",
  "chat": "chat",
  "patterns": "habitudes",
  "probe": "test",
});

/** compact USD formatting for the LLM usage panel */
function usd(v: number): string {
  if (v === 0) return "$0";
  if (v >= 1) return `$${v.toFixed(2)}`;
  if (v >= 0.01) return `$${v.toFixed(3)}`;
  return `$${v.toFixed(4)}`;
}

function tokensShort(n: number): string {
  if (n >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}k`;
  return String(n);
}

// sticky section menu of the settings page (anchors, scroll-spy)
const SECTIONS = [
  { id: "account", label: "Account" },
  { id: "language", label: "Language" },
  { id: "explanations", label: "Explanations" },
  { id: "chat", label: "Chat model" },
  { id: "embeddings", label: "Embeddings" },
  { id: "sync", label: "Automatic sync" },
  { id: "storage", label: "Storage" },
  { id: "reference", label: "Reference pool" },
  { id: "opponents", label: "Opponent accounts" },
  { id: "backups", label: "Database backups" },
  { id: "database", label: "Database" },
  { id: "danger", label: "Danger zone" },
];

/** one text field + helper line; placeholder shows where the current value
 * comes from (env or code default) when it differs from what's stored */
function Field({ label, hint, value, onChange, type = "text", placeholder }: {
  label: string; hint: string; value: string; onChange: (v: string) => void;
  type?: string; placeholder?: string;
}) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-sm font-medium">{label}</span>
      <Input type={type} value={value} placeholder={placeholder}
             onChange={(e) => onChange(e.target.value)} />
      <span className="text-xs text-muted-foreground">{hint}</span>
    </label>
  );
}

/** where the SQLite file lives, and the only way to move it. The server
 * re-points live: copy (VACUUM INTO) or start fresh, old file kept as backup. */
function DbCard() {
  const t = useT();
  const activity = useActivity();
  const [db, setDb] = useState<DbLocation | null>(null);
  const [path, setPath] = useState("");
  const [mode, setMode] = useState<"move" | "new">("move");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    api.dbLocation().then(setDb)
      .catch((e) => setErr(String(e instanceof Error ? e.message : e)));
  }, []);

  async function apply() {
    if (!path.trim()) return;
    setBusy(true); setErr(null); setMsg(null);
    try {
      const r = await activity.run({
        label: mode === "move"
          ? t("moving the database…") : t("creating a new database…"),
        done: t("database ready"),
        target: { kind: "settings", section: "database" },
      }, () => api.setDbLocation(path.trim(), mode));
      setMsg(mode === "move"
        ? t("moved — {games} games now at {path}. The old file stays on disk as a backup; delete it when you are sure.",
            { games: r.games, path: r.path })
        : t("new empty database now at {path}. The old one stays where it was (the redirect follows it: set it back by pointing this field at it… after deleting its .location sidecar).",
            { path: r.path }));
      setPath("");
      setDb(await api.dbLocation());
    } catch (e) {
      setErr(String(e instanceof Error ? e.message : e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base">{t("Database")}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <p className="text-sm">
          {db ? (
            <>
              <code className="break-all">{db.path}</code>
              {db.size_bytes != null && (
                <span className="text-xs text-muted-foreground">
                  {" "}&nbsp;·&nbsp;{(db.size_bytes / 1048576).toFixed(0)} MB
                </span>
              )}
              {db.redirected && (
                <span className="block text-xs text-muted-foreground">
                  ({t("the server was started pointing at")} <code>{db.opened_as}</code>
                  &nbsp;— {t("a redirect there follows this file")})
                </span>
              )}
            </>
          ) : t("loading…")}
        </p>
        <Field label={t("New path")} value={path} onChange={setPath}
               placeholder="/absolute/path/to/chessstats.db"
               hint={t("Absolute path on the machine running the server (start with / or ~), ending in .db. Parent folders are created; an existing file there is never overwritten.")} />
        <Segmented label={t("on change")} value={mode}
                   onChange={(v) => setMode(v as "move" | "new")}
                   options={[
                     { v: "move", label: t("move data here"), title: t("copy the current database (games, analyses, favorites, drills) to the new path — the recommended choice") },
                     { v: "new", label: t("start a new database"), title: t("empty database at the new path — the old one stays on disk untouched") },
                   ]} />
        <div className="flex items-center gap-2">
          <Button variant="outline" onClick={apply} disabled={busy || !path.trim()}>
            {busy ? t("applying…") : mode === "move" ? t("Move database") : t("Create new database")}
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">
          {t("Takes effect immediately — no restart. A consistent snapshot is copied (VACUUM INTO), verified against the live game count, then the server switches over and leaves a redirect at the old path so the usual startup command keeps finding the data. The old file is never deleted: clean it up yourself once you are happy. Moving is blocked while a sync/analysis job is running.")}
        </p>
        {msg && !err && <p className="text-sm text-success">{msg}</p>}
        {err && <p className="text-sm text-destructive">{err}</p>}
      </CardContent>
    </Card>
  );
}

/** Storage retention: the server sweeps regeneratable caches off games
 * older than the window once a day when enabled — generated LLM text
 * (moment explanations, debrief, coach chat) and/or the cached position
 * embeddings (the Patterns page cache, by far the biggest table). Games,
 * moves and engine analysis always stay. "Run now" does the same on the
 * spot; disabled halves are left alone. */
function StorageCard({ days, enabled, embeddings, onDays, onEnabled,
                       onEmbeddings }: {
  days: number; enabled: boolean; embeddings: boolean;
  onDays: (v: number) => void; onEnabled: (v: boolean) => void;
  onEmbeddings: (v: boolean) => void;
}) {
  const t = useT();
  const locale = useLocale();
  const activity = useActivity();
  const [st, setSt] = useState<PurgeStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    api.purgeStatus().then(setSt)
      .catch((e) => setErr(String(e instanceof Error ? e.message : e)));
  }, [days]);

  async function runNow() {
    const due = (enabled && st && st.games_due) || 0;
    const dueEmb = (embeddings && st && st.embed_positions_due) || 0;
    const dueStale = (embeddings && st && st.stale_vectors_due) || 0;
    if (due > 0 || dueEmb > 0 || dueStale > 0) {
      const parts: string[] = [];
      if (due > 0) parts.push(t("the AI coach text (moment explanations, debrief, chat) of {count} game{plural}", { count: due, plural: due === 1 ? "" : "s" }));
      if (dueEmb + dueStale > 0) parts.push(t("{count} cached position embeddings{stale}", {
        count: (dueEmb + dueStale).toLocaleString(locale),
        stale: dueStale > 0 ? t(" (including {count} rows of superseded embedding models)", { count: dueStale.toLocaleString(locale) }) : "",
      }));
      if (!window.confirm(t("Delete {parts} older than {days} days? The games themselves stay, and both caches regenerate: text on the game page, embeddings on the next refresh.",
        { parts: parts.join(t(" and ")), days: st!.days }))) {
        return;
      }
    }
    setBusy(true); setErr(null); setMsg(null);
    try {
      const r = await activity.run({
        label: t("running the storage sweep…"),
        done: t("storage sweep done"),
        target: { kind: "settings", section: "storage" },
      }, () => api.purgeRun());
      const bits: string[] = [];
      if (r.games) bits.push(t("coach notes on {count} game{plural}", { count: r.games, plural: r.games === 1 ? "" : "s" }));
      if (r.positions) bits.push(t("embeddings of {count} position{plural}", { count: r.positions.toLocaleString(locale), plural: r.positions === 1 ? "" : "s" }));
      if (r.stale_vectors) bits.push(t("{count} superseded-model vector row{plural}", { count: r.stale_vectors.toLocaleString(locale), plural: r.stale_vectors === 1 ? "" : "s" }));
      setMsg(bits.length
        ? (r.freed_bytes != null
            ? t("cleared {bits} — {mb} MB back on disk{deferred}", {
                bits: bits.join(" + "), mb: (r.freed_bytes / 1048576).toFixed(0),
                deferred: r.vacuum_error ? t(" (compact deferred: {err})", { err: r.vacuum_error }) : "",
              })
            : t("cleared {bits}", { bits: bits.join(" + ") }) +
              (r.vacuum_error ? t(" (compact deferred: {err})", { err: r.vacuum_error }) : ""))
        : t("nothing older than the window to clear"));
      setSt(await api.purgeStatus());
    } catch (e) {
      setErr(String(e instanceof Error ? e.message : e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base">{t("Storage — retention")}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <label className="flex flex-col gap-1">
          <Select value={String(days)}
                  onValueChange={(v) => onDays(Number(v))}>
            <SelectTrigger size="sm" className="w-44"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="30">{t("1 month")}</SelectItem>
              <SelectItem value="90">{t("3 months")}</SelectItem>
              <SelectItem value="180">{t("6 months")}</SelectItem>
              <SelectItem value="365">{t("1 year")}</SelectItem>
              <SelectItem value="730">{t("2 years")}</SelectItem>
              <SelectItem value="1095">{t("3 years")}</SelectItem>
            </SelectContent>
          </Select>
          <span className="text-xs text-muted-foreground">
            {t("Games, moves and engine analysis always stay — only what the server regenerates itself is shed past this window. The sweep runs once a day; Save first to activate. Off by default.")}
          </span>
        </label>
        <label className="flex items-start gap-2">
          <input type="checkbox" className="mt-1 size-5" checked={enabled}
                 onChange={(e) => onEnabled(e.target.checked)} />
          <span className="text-sm">
            <span className="font-medium">{t("Delete AI coach text")}</span>
            <span className="block text-xs text-muted-foreground">
              {t("Moment explanations, the debrief and each game’s coach chat of older games. The game page regenerates them on demand.")} {st != null &&
                t("{count} game(s) due.", { count: st.games_due.toLocaleString(locale) })}
            </span>
          </span>
        </label>
        <label className="flex items-start gap-2">
          <input type="checkbox" className="mt-1 size-5" checked={embeddings}
                 onChange={(e) => onEmbeddings(e.target.checked)} />
          <span className="text-sm">
            <span className="font-medium">{t("Delete position embeddings")}</span>
            <span className="block text-xs text-muted-foreground">
              {t("The Patterns page cache — by far the heaviest table. Only positions seen exclusively in older games go; the next refresh re-embeds anything inside the window (Patterns then describes recent history). Vectors of superseded embedding models are always swept too.")} {st != null &&
                t("{count} row(s) due.", { count: (st.embed_positions_due + st.stale_vectors_due).toLocaleString(locale) })}
            </span>
          </span>
        </label>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={runNow} disabled={busy}>
            {busy ? t("sweeping…") : t("Run sweep now")}
          </Button>
          {st?.last_run_utc && (
            <span className="text-xs text-muted-foreground">
              {t("last sweep {when}", { when: formatDateTime(st.last_run_utc, locale) })}
            </span>
          )}
        </div>
        {msg && !err && <p className="text-sm text-success">{msg}</p>}
        {err && <p className="text-sm text-destructive">{err}</p>}
      </CardContent>
    </Card>
  );
}

/** Danger zone: the "delete this account" button, minus the SQL client.
 * Wipes everything belonging to the DISPLAYED account — every game its
 * session played, all rows derived from those games, its habit coach,
 * reports and the rating history of every handle of the session. Other
 * accounts are untouched; the login stays (↻ re-sync can rebuild);
 * shared caches stay. Type the username to arm; the server refuses while
 * a sync job runs (409). No undo. */
function DangerZoneCard({ user, displayName, onSettingsReset }: {
  user: string; displayName: string | null; onSettingsReset: () => void;
}) {
  const who = displayName ?? user;   // profile name when known — wipe resolves it
  const t = useT();
  const locale = useLocale();
  const activity = useActivity();
  const [confirm, setConfirm] = useState("");
  const [alsoSettings, setAlsoSettings] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  async function wipe() {
    setBusy(true); setErr(null); setDone(null);
    try {
      const r = await activity.run({
        label: t("deleting account data…"),
        done: t("account data deleted"),
        target: { kind: "settings", section: "danger" },
      }, () => api.wipeAccountData(who, { also_settings: alsoSettings }));
      const n = r.games;
      setDone(t("{n} game{plural} of {user} deleted", {
        n: n.toLocaleString(locale), plural: n === 1 ? "" : "s", user: who,
      }) + (alsoSettings ? t(" Settings erased too.") : ""));
      setConfirm("");
      if (alsoSettings) onSettingsReset();
    } catch (e) {
      setErr(String(e instanceof Error ? e.message : e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="border-destructive/30">
      <CardHeader className="pb-2">
        <CardTitle className="text-base text-destructive">{t("Danger zone")}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <p className="text-xs text-muted-foreground">
          {t("Erases EVERY game, move, engine analysis, coach text, chat, drill, visit, favourite and rating linked to {user} — on every site where this account plays (chess.com, lichess…). Data belonging to another login is untouched. The login stays (a re-sync can rebuild it). Blocked while a sync runs. No undo.", { user: who })}
        </p>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={alsoSettings}
                 onChange={(e) => setAlsoSettings(e.target.checked)} />
          {t("Also erase this account's settings (LLM, language, sync schedules)")}
        </label>
        <div className="flex items-center gap-2">
          <Input value={confirm} onChange={(e) => setConfirm(e.target.value)}
                 placeholder={t("Type {word} to confirm", { word: who })}
                 className="max-w-52" />
          <Button variant="destructive" onClick={wipe}
                  disabled={busy || confirm !== who}>
            {busy ? t("deleting…") : t("Delete {user}'s data", { user: who })}
          </Button>
        </div>
        {err && <span className="text-sm text-destructive">{err}</span>}
        {done && <span className="text-sm text-success">{done}</span>}
      </CardContent>
    </Card>
  );
}

/** Database backups: one verified VACUUM INTO snapshot per period (timer
 * or this button), newest kept. Download/delete per snapshot; restoring =
 * copying a snapshot over the live db file while the app is stopped. */
function BackupsCard({ enabled, interval, keep, onEnabled, onInterval,
                      onKeep }: {
  enabled: boolean; interval: number; keep: number;
  onEnabled: (v: boolean) => void; onInterval: (v: number) => void;
  onKeep: (v: number) => void;
}) {
  const t = useT();
  const locale = useLocale();
  const activity = useActivity();
  const [files, setFiles] = useState<BackupFile[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    api.backups().then((r) => setFiles(r.backups))
      .catch((e) => setErr(String(e instanceof Error ? e.message : e)));
  }, []);

  async function runNow() {
    setBusy(true); setErr(null); setMsg(null);
    try {
      const r = await activity.run({
        label: t("creating a backup…"),
        done: t("backup saved"),
        target: { kind: "settings", section: "backups" },
      }, () => api.backupRun());
      setMsg(t("snapshot saved — {name} ({mb} MB, {n} games)",
        { name: r.name, mb: (r.bytes / 1048576).toFixed(0),
          n: r.games.toLocaleString(locale) })
        + (r.pruned.length
            ? t(" — {count} old backup(s) pruned",
                { count: r.pruned.length }) : ""));
      setFiles((await api.backups()).backups);
    } catch (e) {
      setErr(String(e instanceof Error ? e.message : e));
    } finally {
      setBusy(false);
    }
  }

  async function remove(name: string) {
    if (!window.confirm(t("delete backup {name}?", { name }))) return;
    setErr(null); setMsg(null);
    try {
      await api.backupDelete(name);
      setMsg(t("deleted {name}", { name }));
      setFiles((await api.backups()).backups);
    } catch (e) {
      setErr(String(e instanceof Error ? e.message : e));
    }
  }

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base">{t("Database backups")}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <label className="flex items-start gap-2">
          <input type="checkbox" className="mt-1 size-5" checked={enabled}
                 onChange={(e) => onEnabled(e.target.checked)} />
          <span className="text-sm">
            <span className="font-medium">{t("Back the database up automatically")}</span>
            <span className="block text-xs text-muted-foreground">
              {t("One verified snapshot per period in the backups/ folder next to the database — the newest ones are kept, older ones pruned. Save first to activate. Off by default.")}
            </span>
          </span>
        </label>
        <div className="flex flex-wrap items-end gap-3">
          <Field label={t("Interval (hours)")} type="number" value={String(interval)}
                 onChange={(v) => onInterval(Number(v))}
                 hint={t("1–720. 168 = once a week. Timer restarts on every backup, manual run included.")} />
          <Field label={t("Snapshots kept")} type="number" value={String(keep)}
                 onChange={(v) => onKeep(Number(v))}
                 hint={t("1–100")} />
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={runNow} disabled={busy}>
            {busy ? t("backing up…") : t("Back up now")}
          </Button>
          {files != null && !busy && (
            <span className="text-xs text-muted-foreground">
              {t("{count} backup(s) on disk", { count: files.length })}
            </span>
          )}
        </div>
        {files != null && files.length === 0 && (
          <p className="text-xs text-muted-foreground">
            {t("no backup yet — run one now or turn on the weekly backup")}
          </p>
        )}
        {files != null && files.length > 0 && (
          <ul className="flex flex-col gap-1">
            {files.map((f) => (
              <li key={f.name}
                  className="flex flex-wrap items-center gap-2 text-sm">
                <span className="font-mono text-xs">{f.name}</span>
                <span className="text-xs text-muted-foreground">
                  {formatDateTime(f.utc, locale)} ·{" "}
                  {(f.bytes / 1048576).toFixed(0)} MB{" "}
                  {f.games != null && t("{n} game(s)", { n: f.games.toLocaleString(locale) })}
                </span>
                <span className="ml-auto flex items-center gap-1">
                  <a href={`/api/settings/backups/${encodeURIComponent(f.name)}/download`}
                     className="text-xs text-primary underline underline-offset-2">
                    {t("download")}
                  </a>
                  <button type="button"
                          className="text-xs text-destructive underline underline-offset-2"
                          onClick={() => remove(f.name)}>
                    {t("delete")}
                  </button>
                </span>
              </li>
            ))}
          </ul>
        )}
        <p className="text-xs text-muted-foreground">
          {t("A snapshot is a complete verified copy of everything (games, analysis, settings). Restore = stop the app, copy the snapshot over the live database file (the path on the Database card), start again.")}
        </p>
        {msg && !err && <p className="text-sm text-success">{msg}</p>}
        {err && <p className="text-sm text-destructive">{err}</p>}
      </CardContent>
    </Card>
  );
}

/** Fair-play reference pool: the library + the Lichess sample, with the
 * split, a way to (re)build the sample and a way to remove it again (self
 * games, their engine data and payloads are untouched). */
function ReferencePoolCard() {
  const t = useT();
  const locale = useLocale();
  const activity = useActivity();
  const [pool, setPool] = useState<ReferencePool | null>(null);
  const [status, setStatus] = useState<ReferenceStatus | null>(null);
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [starting, setStarting] = useState(false);
  const [jobId, setJobId] = useState<number | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const refresh = () => {
    api.referencePool().then(setPool)
      .catch((e) => setErr(String(e instanceof Error ? e.message : e)));
    api.referenceStatus().then((s) => {
      setStatus(s);
      if (s.active_job) setJobId(s.active_job.job_id);
    }).catch(() => {});
  };
  useEffect(refresh, []);

  useEffect(() => {
    if (jobId == null) return;
    let stop = false;
    const tick = async () => {
      try {
        const j = await api.job(jobId);
        if (stop) return;
        let message: string | null = null;
        if (j.cursor) {
          try {
            const cur = JSON.parse(j.cursor) as { message?: unknown };
            if (typeof cur.message === "string") message = cur.message;
          } catch { /* non-JSON cursor is ignored */ }
        }
        if (message) setProgress(message);
        if (j.status === "complete" || j.status === "failed") {
          stop = true;
          setJobId(null);
          setProgress(null);
          setMsg(j.status === "failed"
            ? t("Build failed: {error}", { error: j.error ?? "unknown error" })
            : t("Reference sample updated"));
          refresh();
        }
      } catch {
        /* a lost poll just retries */
      }
    };
    tick();
    const h = setInterval(tick, 3000);
    return () => { stop = true; clearInterval(h); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobId]);

  async function purgeNow() {
    setBusy(true); setErr(null); setMsg(null);
    try {
      const r = await activity.run({
        label: t("removing the reference sample…"),
        done: t("reference sample removed"),
        target: { kind: "settings", section: "reference" },
      }, () => api.referencePurge());
      setMsg(t("{n} reference game(s) removed",
               { n: r.games.toLocaleString(locale) }));
      setArmed(false);
      refresh();
    } catch (e) {
      setErr(String(e instanceof Error ? e.message : e));
    } finally {
      setBusy(false);
    }
  }

  async function buildNow() {
    setStarting(true); setErr(null); setMsg(null);
    try {
      const r = await api.referenceBuild();
      setJobId(r.job_id);
      setProgress(t("Building the sample…"));
      activity.poke();            // ReferenceBuildIndicator polls immediately
    } catch (e) {
      setErr(String(e instanceof Error ? e.message : e));
    } finally {
      setStarting(false);
    }
  }

  const refGames = pool?.reference_games ?? 0;
  const needsBuild = refGames === 0;
  const needsUpdate = refGames > 0 && Boolean(status?.incomplete || status?.stale);
  const showBuild = Boolean(status && (needsBuild || needsUpdate));
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base">{t("Reference pool — fair-play baseline")}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <p className="text-xs text-muted-foreground">
          {t("The fair-play verdicts compare every game against a reference pool: your own analyzed games plus a Lichess open-database sample (500 games per 200-Elo band from 400 up, rapid/blitz, bots excluded). It is additive — removing the sample never touches your games.")}
        </p>
        {pool && (
          <p className="text-sm">
            {t("{games} analyzed games", { games: pool.games.toLocaleString(locale) })}
            {" · "}
            {t("{n} from the Lichess sample", { n: refGames.toLocaleString(locale) })}
          </p>
        )}
        {status && refGames > 0 && (
          <div className="flex flex-col gap-1 text-xs text-muted-foreground">
            {status.per_band != null ? (
              <p>{t("Sample: {month} · {perBand} games per band",
                { month: status.month ?? "—",
                  perBand: status.per_band.toLocaleString(locale) })}</p>
            ) : (
              <p className="text-warning">
                {t("Legacy sample — rebuild it to reach {target} games per band",
                  { target: status.target_per_band })}
              </p>
            )}
            {status.incomplete && status.per_band != null && (
              <p className="text-warning">
                {t("Sample is incomplete ({perBand} of {target} games per band)",
                  { perBand: status.per_band,
                    target: status.target_per_band })}
              </p>
            )}
            {status.stale && status.age_days != null && (
              <p className="text-warning">
                {t("Sample is older than {days} days — update it to follow the latest Lichess dump",
                  { days: Math.round(status.age_days) })}
              </p>
            )}
            {status.stale && status.age_days == null && (
              <p className="text-warning">
                {t("Sample age is unknown — update it to follow the latest Lichess dump")}
              </p>
            )}
          </div>
        )}
        {progress && (
          <p className="text-xs text-muted-foreground">
            {t("Building in the background — progress: {message}", { message: progress })}
          </p>
        )}
        <div className="flex items-center gap-2 flex-wrap">
          {showBuild && (
            <Button size="sm" onClick={buildNow} disabled={starting || jobId != null}>
              {starting
                ? t("Building the sample…")
                : needsUpdate ? t("Update the Lichess sample")
                  : t("Build the Lichess sample")}
            </Button>
          )}
          <Button variant={armed ? "destructive" : "outline"} size="sm"
                  onClick={() => (armed ? purgeNow() : setArmed(true))}
                  disabled={busy || !pool || refGames === 0 || jobId != null}>
            {busy
              ? t("removing…")
              : armed
                ? t("Confirm — remove {n} reference games",
                    { n: refGames.toLocaleString(locale) })
                : t("Remove the Lichess sample")}
          </Button>
          {armed && (
            <Button variant="outline" size="sm" disabled={busy}
                    onClick={() => setArmed(false)}>
              {t("cancel")}
            </Button>
          )}
        </div>
        {msg && <p className="text-sm text-success">{msg}</p>}
        {err && <p className="text-sm text-destructive">{err}</p>}
      </CardContent>
    </Card>
  );
}

/** Opponent account watch: one status check per opponent handle (chess.com
 * isClosed/404, lichess 404), stored locally; badge + filter on the games
 * list. The sweep runs on its own timer or right here. */
function OpponentsCard({ enabled, interval, onEnabled, onInterval }: {
  enabled: boolean; interval: number;
  onEnabled: (v: boolean) => void; onInterval: (v: number) => void;
}) {
  const t = useT();
  const locale = useLocale();
  const activity = useActivity();
  const [st, setSt] = useState<OpponentWatchStatus | null>(null);
  const [report, setReport] = useState<OpponentClosedReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [busyFlags, setBusyFlags] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const refresh = () => {
    api.opponentsWatch().then((s) => {
      setSt(s);
      // the report only matters once the watch actually found something bad
      if (s.closed + s.gone > 0) api.opponentsClosedReport().then(setReport);
    })
      .catch((e) => setErr(String(e instanceof Error ? e.message : e)));
  };
  useEffect(refresh, []);

  async function runNow() {
    setBusy(true); setErr(null); setMsg(t("checking every opponent account… a few minutes"));
    try {
      const { job_id } = await api.opponentsWatchRun();
      activity.poke();       // show the sweep chip in the activity dock
      const timer = setInterval(async () => {
        try {
          const j = await api.job(job_id);
          if (j.status === "complete" || j.status === "failed") {
            clearInterval(timer);
            setBusy(false);
            refresh();
            setMsg(j.status === "failed"
              ? t("sweep failed: {error}", { error: j.error ?? "unknown error" })
              : null);
          }
        } catch {
          /* a lost poll just retries */
        }
      }, 3000);
    } catch (e) {
      setBusy(false); setMsg(null);
      setErr(String(e instanceof Error ? e.message : e));
    }
  }

  async function runFlags() {
    setBusyFlags(true); setErr(null);
    setMsg(t("fetching country flags — one profile read per opponent…"));
    try {
      const { job_id } = await api.opponentsCountriesRun();
      activity.poke();       // show the flags chip in the activity dock
      const timer = setInterval(async () => {
        try {
          const j = await api.job(job_id);
          if (j.status === "complete" || j.status === "failed") {
            clearInterval(timer);
            setBusyFlags(false);
            refresh();
            setMsg(j.status === "failed"
              ? t("sweep failed: {error}", { error: j.error ?? "unknown error" })
              : null);
          }
        } catch {
          /* a lost poll just retries */
        }
      }, 3000);
    } catch (e) {
      setBusyFlags(false); setMsg(null);
      setErr(String(e instanceof Error ? e.message : e));
    }
  }

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base">{t("Opponent accounts — status watch")}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <label className="flex items-start gap-2">
          <input type="checkbox" className="mt-1 size-5" checked={enabled}
                 onChange={(e) => onEnabled(e.target.checked)} />
          <span className="text-sm">
            <span className="font-medium">{t("Check opponent accounts automatically")}</span>
            <span className="block text-xs text-muted-foreground">
              {t("One request per opponent handle on each site — the same polite delays as a game sync — then the accounts of your games get a badge (closed / gone) and the games list gets an opp filter. Save first to activate. Off by default.")}
            </span>
          </span>
        </label>
        <Field label={t("Interval (hours)")} type="number" value={String(interval)}
               placeholder="168"
               onChange={(v) => onInterval(Number(v))}
               hint={t("1–720. 168 = once a week. Timer restarts on every check, manual run included.")} />
        <div className="flex items-center gap-2 flex-wrap">
          <Button variant="outline" size="sm" onClick={runNow} disabled={busy}>
            {busy ? t("checking…") : t("Check accounts now")}
          </Button>
          {st?.last_sweep_utc && (
            <span className="text-xs text-muted-foreground">
              {t("last check {when}", { when: formatDateTime(st.last_sweep_utc, locale) })}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <Button variant="outline" size="sm" onClick={runFlags} disabled={busyFlags}>
            {busyFlags ? t("fetching flags…") : t("Fetch flags")}
          </Button>
          {st && (st.opponents_total ?? 0) > 0 && (
            <span className="text-xs text-muted-foreground">
              {t("{known} of {total} opponents have a country flag", {
                known: st.countries_known ?? 0,
                total: st.opponents_total ?? 0,
              })}
            </span>
          )}
        </div>
        {st && st.n > 0 && (
          <p className="text-xs text-muted-foreground">
            {t("{n} opponent account(s) on record", { n: st.n.toLocaleString(locale) })}
            {": "}
            <span style={{ color: "var(--success)" }}>{t("open")} {st.open.toLocaleString(locale)}</span>{" · "}
            <span style={{ color: "var(--error)" }}>{t("closed")} {st.closed.toLocaleString(locale)}</span>{" · "}
            <span style={{ color: "var(--warning)" }}>{t("gone")} {st.gone.toLocaleString(locale)}</span>{" · "}
            {t("unknown")} {st.unknown.toLocaleString(locale)}
          </p>
        )}
        <p className="text-xs text-muted-foreground">
          {t("Neither site publishes a “flagged as cheater” state — what is detectable: closed (banned or closed by hand, chess.com says so), gone (deleted — a renamed chess.com handle is re-checked under its new name first), and last-seen timestamps. “unknown” = a network failure, never counted as closed.")}
        </p>
        {report && report.accounts.length > 0 && (
          <p className="text-xs text-muted-foreground">
            {t("the full report — closed/gone accounts and the games you played against them — is on the opponents tab",)}
          </p>
        )}
        {msg && !err && <p className="text-sm text-success">{msg}</p>}
        {err && <p className="text-sm text-destructive">{err}</p>}
      </CardContent>
    </Card>
  );
}

/** The signed-in session: both handles (chess.com / lichess) it logs in
 * under, and the only place to link or unlink one. Games belong to the
 * session, not the handle — unlinking keeps everything already imported. */
function AccountCard({ user, onAccounts, onRenamed }:
  { user: string; onAccounts: (a: Account[]) => void;
    onRenamed?: (name: string) => void }) {
  const t = useT();
  const [acc, setAcc] = useState<Account | null>(null);
  const [linkSource, setLinkSource] = useState<Site | null>(null);
  const [linkName, setLinkName] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [nameEdit, setNameEdit] = useState("");
  // keep the edit field in sync with the loaded profile
  useEffect(() => { setNameEdit(acc?.display_name ?? ""); }, [acc?.display_name]);

  useEffect(() => {
    setAcc(null); setLinkSource(null); setLinkName(""); setErr(null);
    api.accounts()
      .then((list) => {
        setAcc(list.find((a) => a.display_name === user
                             || a.username === user
                             || a.chesscom_username === user
                             || a.lichess_username === user) ?? null);
        onAccounts(list);
      })
      .catch((e) => setErr(String(e instanceof Error ? e.message : e)));
  }, [user, onAccounts]);

  async function link() {
    if (!linkName.trim() || busy || !linkSource) return;
    setBusy(true); setErr(null);
    try {
      await api.linkSession(user, linkName.trim(), linkSource);
      setLinkSource(null); setLinkName("");
      const list = await api.accounts();
      setAcc(list.find((a) => a.display_name === user
                           || a.username === user
                           || a.chesscom_username === user
                           || a.lichess_username === user) ?? null);
      onAccounts(list);
    } catch (e) {
      setErr(String(e instanceof Error ? e.message : e));
    } finally {
      setBusy(false);
    }
  }

  async function unlink(source: Site) {
    if (!acc) return;
    if (!window.confirm(t("Unlinking removes the login handle; the imported games stay with the session.")))
      return;
    setBusy(true); setErr(null);
    try {
      await api.unlinkSource(acc.self_player_id, source);
      const list = await api.accounts();
      setAcc(list.find((a) => a.display_name === user
                           || a.username === user
                           || a.chesscom_username === user
                           || a.lichess_username === user) ?? null);
      onAccounts(list);
    } catch (e) {
      setErr(String(e instanceof Error ? e.message : e));
    } finally {
      setBusy(false);
    }
  }

  async function rename() {
    if (!acc || busy) return;
    const n = nameEdit.trim();
    if (!n || n === acc.display_name) return;
    setBusy(true); setErr(null);
    try {
      await api.renameSession(acc.self_player_id, n);
      const list = await api.accounts();
      setAcc(list.find((a) => a.display_name === n
                           || a.username === n
                           || a.chesscom_username === n
                           || a.lichess_username === n) ?? null);
      onAccounts(list);
      onRenamed?.(n);
    } catch (e) {
      setErr(String(e instanceof Error ? e.message : e).replace(/^4\d\d |^5\d\d /, ""));
    } finally { setBusy(false); }
  }

  const row = (source: Site, name: string | null, games: number) => (
    <div className="flex items-center gap-2 text-sm">
      <SiteIcon site={source} />
      <span className="text-xs text-muted-foreground w-24">
        {t(source === "chesscom" ? "chess.com handle" : "lichess handle")}
      </span>
      {name ? (
        <>
          <span className="font-medium">{name}</span>
          <span className="text-xs text-muted-foreground">
            {t("linked {games} game{plural}",
               { games: games.toLocaleString(), plural: games === 1 ? "" : "s" })}
          </span>
          {acc && (
            <Button variant="ghost" size="sm" className="ml-auto h-6 text-xs"
                    disabled={busy} onClick={() => unlink(source)}>
              {t("unlink")}
            </Button>
          )}
        </>
      ) : linkSource === source ? (
        <>
          <Input value={linkName} onChange={(e) => setLinkName(e.target.value)}
                 placeholder={t(source === "chesscom"
                   ? "chess.com username for this session"
                   : "lichess username for this session")}
                 className="h-7 w-52" autoFocus />
          <Button variant="outline" size="sm" className="h-6 text-xs"
                  disabled={busy || !linkName.trim()} onClick={link}>
            {busy ? t("checking…") : t("link")}
          </Button>
          <Button variant="ghost" size="sm" className="h-6 text-xs"
                  disabled={busy} onClick={() => { setLinkSource(null); setLinkName(""); }}>
            {t("cancel")}
          </Button>
        </>
      ) : (
        <>
          <span className="text-xs text-muted-foreground">{t("not linked")}</span>
          <Button variant="ghost" size="sm" className="ml-auto h-6 text-xs"
                  disabled={busy} onClick={() => setLinkSource(source)}>
            {t(source === "chesscom" ? "link a chess.com username…"
                                    : "link a lichess username…")}
          </Button>
        </>
      )}
    </div>
  );

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base">{t("This account")}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <p className="text-sm text-muted-foreground">
          {t("{user} — your profile. Linked handles below open the same library.",
             { user: acc?.display_name ?? user })}
        </p>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-xs text-muted-foreground w-24 shrink-0">
            {t("Profile name")}
          </span>
          <Input value={nameEdit} onChange={(e) => setNameEdit(e.target.value)}
                 disabled={!acc || busy} className="h-7 w-52" />
          <Button variant="outline" size="sm" className="h-6 text-xs"
                  disabled={!acc || busy || !nameEdit.trim()
                            || nameEdit.trim() === acc.display_name}
                  onClick={rename}>
            {t("rename")}
          </Button>
        </div>
        {acc ? (
          <div className="flex flex-col gap-2">
            {row("chesscom", acc.chesscom_username, acc.chesscom_games)}
            {row("lichess", acc.lichess_username, acc.lichess_games)}
          </div>
        ) : t("loading…")}
        {err && <p className="text-sm text-destructive">{err}</p>}
      </CardContent>
    </Card>
  );
}

export function SettingsPage({ user, onAccounts, onRenamed, profileName,
                             focusSection }:
  { user: string; onAccounts: (a: Account[]) => void;
    onRenamed?: (name: string) => void; profileName?: string | null;
    focusSection?: string | null }) {
  const t = useT();
  const activity = useActivity();
  const { lang, setLang } = useLang();
  const [howShown, setHowShown] = usePersistentState("chessstats.how.shown", true);
  const [s, setS] = useState<LlmSettings | null>(null);
  const [env, setEnv] = useState<Partial<LlmSettings>>({});
  const [defaults, setDefaults] = useState<LlmSettings | null>(null);
  // the last server-known settings — the dirty form compares against it
  const [baseline, setBaseline] = useState<LlmSettings | null>(null);
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [test, setTest] = useState<SettingsTestResult | null>(null);
  const [activeSection, setActiveSection] = useState(SECTIONS[0].id);
  const [usage, setUsage] = useState<LlmUsageSummary | null>(null);
  const [usageTick, setUsageTick] = useState(0);

  // token usage + cost estimate (recomputed server-side from the CURRENT
  // prices: saved prices or built-in defaults)
  useEffect(() => {
    api.llmUsage(user).then(setUsage).catch(() => setUsage(null));
  }, [user, usageTick]);

  // scroll-spy for the section menu: the last section whose top passed
  // just under the sticky bar is the current one
  useEffect(() => {
    const onScroll = () => {
      let cur = SECTIONS[0].id;
      for (const sec of SECTIONS) {
        const el = document.getElementById(`sec-${sec.id}`);
        if (el && el.getBoundingClientRect().top <= 150) cur = sec.id;
      }
      setActiveSection(cur);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    onScroll();
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  const jumpToSection = (id: string) => {
    document.getElementById(`sec-${id}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
    setActiveSection(id);
  };

  // deep link from the global reference-build chip: land on the Reference pool
  // card once the settings (and therefore the section cards) are rendered.
  const jumpedSection = useRef<string | null>(null);
  useEffect(() => {
    if (!focusSection || !s || jumpedSection.current === focusSection) return;
    jumpedSection.current = focusSection;
    setActiveSection(focusSection);
    const land = () =>
      document.getElementById(`sec-${focusSection}`)?.scrollIntoView?.(
        { behavior: "auto", block: "start" });
    land();
    // cards above finish loading asynchronously and push the target down:
    // re-align on layout growth during the first seconds after the deep link
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined" && document.body) {
      ro = new ResizeObserver(land);
      ro.observe(document.body);
    }
    const stop = window.setTimeout(() => ro?.disconnect(), 4_000);
    return () => { ro?.disconnect(); window.clearTimeout(stop); };
  }, [focusSection, s]);

  // ?account=: the effective settings of the SIGNED-IN session (account row
  // over the server-wide row) — the page edits the account it shows
  useEffect(() => {
    api.settings(user).then((r) => {
      setS(r.settings); setEnv(r.env); setDefaults(r.defaults); setBaseline(r.settings);
    }).catch((e) => setErr(String(e instanceof Error ? e.message : e)));
  }, [user]);

  // the danger-zone wipe can reset the settings rows — re-pull so the
  // fields show what the server now holds (defaults when they were erased)
  const reload = () => {
    api.settings(user).then((r) => {
      setS(r.settings); setEnv(r.env); setDefaults(r.defaults); setBaseline(r.settings);
    }).catch((e) => setErr(String(e instanceof Error ? e.message : e)));
  };

  const set = <K extends keyof LlmSettings>(k: K, v: LlmSettings[K]) =>
    setS((prev) => (prev ? { ...prev, [k]: v } : prev));

  // dirty = the form differs from the last server state (loaded or saved).
  // Key order is stable: `s` spreads from the same API payload.
  const dirty = s !== null && baseline !== null
    && JSON.stringify(s) !== JSON.stringify(baseline);

  // language is its own save: the interface flips the moment the choice
  // lands on the server (useLang context), no need to press Save
  async function saveLanguage(next: LlmSettings["language"]) {
    setErr(null); setMsg(null);
    try {
      const r = await api.saveSettings({ language: next }, user);
      setS((prev) => (prev ? { ...prev, language: r.settings.language } : prev));
      setBaseline((prev) => (prev ? { ...prev, language: r.settings.language } : prev));
      setLang(r.settings.language);
    } catch (e) {
      setErr(String(e instanceof Error ? e.message : e));
    }
  }

  async function save() {
    if (!s) return;
    setBusy(true); setErr(null); setMsg(null);
    try {
      const r = await api.saveSettings(s, user);
      setS(r.settings); setBaseline(r.settings);
      setUsageTick((n) => n + 1);   // prices may have changed: re-value usage
      setMsg(t("saved"));
    } catch (e) {
      setErr(String(e instanceof Error ? e.message : e));
    } finally {
      setBusy(false);
    }
  }

  async function runTest() {
    setTesting(true); setErr(null); setTest(null);
    try {
      const r = await activity.run({
        label: t("testing the model connection…"),
        done: t("connection test finished"),
        target: { kind: "settings", section: "chat" },
      }, () => api.testSettings(user));
      setTest(r);
    } catch (e) {
      setErr(String(e instanceof Error ? e.message : e));
    } finally {
      setTesting(false);
    }
  }

  if (!s) {
    return (
      <div className="max-w-6xl mx-auto px-4 py-6">
        <p className="text-sm text-muted-foreground">{err ?? t("loading…")}</p>
      </div>
    );
  }

  // pricing: the account's llm_prices entry for the current model wins over
  // the built-in default; values are per 1M tokens in USD
  const customPrices = s.llm_prices ?? {};
  const currentModel = s.llm_model.trim();
  const customPrice = customPrices[currentModel];
  const defaultPrice = usage?.default_prices?.[currentModel];
  const priceValue = (k: keyof LlmPrice) =>
    customPrice && customPrice[k] !== undefined ? String(customPrice[k]) : "";
  const pricePlaceholder = (k: keyof LlmPrice) =>
    defaultPrice && defaultPrice[k] !== undefined ? String(defaultPrice[k]) : "";
  const setPrice = (k: keyof LlmPrice, raw: string) => {
    if (!currentModel) return;
    const base = customPrice ?? defaultPrice
      ?? { input: 0, input_cached: 0, output: 0, peak_multiplier: 1 };
    if (raw.trim() !== "" && Number.isNaN(Number(raw))) return;
    const v = raw.trim() === "" ? 0 : Number(raw);
    const clean = k === "peak_multiplier" ? Math.max(1, v) : Math.max(0, v);
    set("llm_prices", { ...customPrices, [currentModel]: { ...base, [k]: clean } });
  };
  const resetPrice = () => {
    if (!currentModel) return;
    const next = { ...customPrices };
    delete next[currentModel];
    set("llm_prices", next);
  };

  // a field whose value is currently coming from env, not a saved row
  const envHint = (k: keyof LlmSettings) =>
    env[k] !== undefined && defaults && s[k] === env[k]
      ? ` (${t("from environment")})` : "";

  return (
    <div className="max-w-6xl mx-auto px-4 py-6 flex flex-col gap-4">
      <div>
        <h1 className="text-lg font-semibold">{t("Settings")}</h1>
        <p className="text-sm text-muted-foreground mt-1">
          {t("Everything about the app and your data — account, language, explanations, coach model, storage, fair-play reference pool, opponent accounts, backups and the database. Each section is one card; jump straight to it from the menu.")}
        </p>
        <p className="text-sm text-muted-foreground mt-1">
          {t("Model, language and sync settings below belong to the signed-in account — each session has its own. Embeddings and storage are server-wide (one shared model and database).")}
        </p>
      </div>

      <div className="lg:grid lg:grid-cols-[240px_minmax(0,1fr)] lg:gap-6 lg:items-start">
        <nav aria-label={t("Settings sections")}
             className="sticky top-0 z-30 -mx-4 mb-3 flex gap-1 overflow-x-auto border-b bg-background/95 px-4 py-2 backdrop-blur lg:mx-0 lg:mb-0 lg:flex-col lg:overflow-visible lg:rounded-lg lg:border lg:bg-card lg:p-2">
          {SECTIONS.map((sec) => (
            <a key={sec.id} href={`#sec-${sec.id}`}
               onClick={(e) => { e.preventDefault(); jumpToSection(sec.id); }}
               aria-current={activeSection === sec.id ? "true" : undefined}
               className={`shrink-0 whitespace-nowrap lg:whitespace-normal rounded-md px-2.5 py-1.5 text-left text-sm transition-colors ${activeSection === sec.id ? "bg-muted font-medium text-foreground" : "text-muted-foreground hover:bg-muted/60 hover:text-foreground"}`}>
              {t(sec.label)}
            </a>
          ))}
        </nav>

        <div className="flex min-w-0 flex-col gap-4">
      <div id="sec-account" className="scroll-mt-20">
        <AccountCard user={user} onAccounts={onAccounts} onRenamed={onRenamed} />
      </div>

      <div id="sec-language" className="scroll-mt-20">
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">{t("Language")}</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <Segmented label={t("Interface & coach: English / Français")} value={lang}
                     onChange={(v) => saveLanguage(v as LlmSettings["language"])}
                     options={[
                       { v: "en", label: "English", title: t("Interface & coach: English / Français") },
                       { v: "fr", label: "Français", title: t("Interface & coach: English / Français") },
                     ]} />
          <p className="text-xs text-muted-foreground">
            {t("One switch for both: menus, buttons and explainer panels, and the language the coach writes in (debriefs, moment explanations, reports, chat). Text generated earlier stays in the language it was written in — switching regenerates it on the next visit to a game. Chat replies follow the language you write in first. This choice belongs to the signed-in account; each other session keeps its own.")}
          </p>
        </CardContent>
      </Card>
      </div>

      <div id="sec-explanations" className="scroll-mt-20">
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">{t("Explanations")}</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={howShown}
                   onChange={(e) => setHowShown(e.target.checked)} />
            {t("Show \"how to read this\" panels")}
          </label>
          <p className="text-xs text-muted-foreground">
            {t("The collapsible notes under cards and charts — how each number is produced. Uncheck to hide them everywhere.")}
          </p>
        </CardContent>
      </Card>
      </div>

      <div id="sec-chat" className="scroll-mt-20">
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">{t("Chat model")}</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <p className="text-xs text-muted-foreground">
            {t("Which model writes the coach debriefs, moment explanations and reports. Saved in the database and used on the next call — no restart. Resolution per field: saved value > environment variable (CHESSSTATS_LLM_URL / _LLM_MODEL) > built-in default.")}
          </p>
          <Field label={t("Base URL")} value={s.llm_url} placeholder={defaults?.llm_url}
                 onChange={(v) => set("llm_url", v)}
                 hint={t("No trailing slash needed. Ollama: http://localhost:11434/v1 (OpenAI format) or http://localhost:11434 (ollama format). LM Studio: http://localhost:1234/v1.") + envHint("llm_url")} />
          <Field label={t("Model name")} value={s.llm_model} placeholder={defaults?.llm_model}
                 onChange={(v) => set("llm_model", v)}
                 hint={t("Exactly as the server knows it, e.g. qwen3.8-flash-next-iq3_s or llama3.1:8b.") + envHint("llm_model")} />
          <label className="flex flex-col gap-1">
            <span className="text-sm font-medium">{t("API format")}</span>
            <Select value={s.api_format}
                    onValueChange={(v) => set("api_format", v as LlmSettings["api_format"])}>
              <SelectTrigger size="sm" className="w-40"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="openai">openai (/chat/completions)</SelectItem>
                <SelectItem value="ollama">ollama (/api/chat)</SelectItem>
              </SelectContent>
            </Select>
            <span className="text-xs text-muted-foreground">
              {t("openai works for llama.cpp, LM Studio and Ollama’s /v1 shim. Pick ollama only when pointing at bare Ollama without /v1.")}
            </span>
          </label>
          <Field label={t("API key")} type="password" value={s.api_key}
                 placeholder={t("not set")} onChange={(v) => set("api_key", v)}
                 hint={t("Sent as Authorization: Bearer <key> when set. Local servers usually need none; stored plaintext in the local DB.")} />
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <Field label={t("Temperature")} type="number" value={String(s.temperature)}
                   placeholder={String(defaults?.temperature)}
                   onChange={(v) => set("temperature", Number(v))}
                   hint={t("0–2. Lower = more deterministic.")} />
            <Field label={t("Max tokens")} type="number" value={String(s.max_tokens)}
                   placeholder={String(defaults?.max_tokens)}
                   onChange={(v) => set("max_tokens", Number(v))}
                   hint={t("64–32000. Reports override this (3400); reasoning models spend tokens on thinking.")} />
            <Field label={t("Timeout (s)")} type="number" value={String(s.timeout)}
                   placeholder={String(defaults?.timeout)}
                   onChange={(v) => set("timeout", Number(v))}
                   hint={t("5–600. Slow local models need more.")} />
          </div>

          {usage && (
            <div className="border-t pt-4 flex flex-col gap-3">
              <span className="text-sm font-medium">{t("LLM usage")}</span>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                {([
                  ["today", usage.windows.today],
                  ["7 days", usage.windows.week],
                  ["30 days", usage.windows.month],
                  ["all time", usage.windows.all],
                ] as const).map(([label, b]) => (
                  <StatTile key={label} label={t(label)} Icon={Coins}
                            color="var(--chart-1)"
                            value={usd(b.cost_usd)}
                            sub={`${b.calls} ${t("calls")} · ${tokensShort(b.completion_tokens + b.prompt_tokens)} ${t("tokens")}`} />
                ))}
              </div>
              {usage.by_purpose.length > 0 && (
                <div className="flex flex-col gap-1 text-xs">
                  {usage.by_purpose.map((p) => (
                    <div key={p.purpose} className="flex items-center gap-2">
                      <span className="w-24 shrink-0 font-medium">{t(p.purpose)}</span>
                      <span className="text-muted-foreground">
                        {p.calls} {t("calls")} · {tokensShort(p.prompt_tokens + p.completion_tokens)} {t("tokens")}
                        {p.reasoning_tokens > 0
                          ? ` (${t("reasoning")} ${tokensShort(p.reasoning_tokens)})` : ""}
                      </span>
                      <span className="ml-auto tabular-nums">{usd(p.cost_usd)}</span>
                    </div>
                  ))}
                </div>
              )}
              {!usage.price && (
                <p className="text-xs text-warning">
                  {t("No price known for {model} — enter prices above to estimate its cost. Local models cost nothing.",
                     { model: usage.model })}
                </p>
              )}
              <p className="text-xs text-muted-foreground">
                {t("Every prompt, retry and reasoning token is recorded when the model answers. Tokens before 2026-12-18 were not recorded and are not counted.")}
              </p>
            </div>
          )}

          <div className="border-t pt-4 flex flex-col gap-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-medium">{t("Pricing (per 1M tokens, USD)")}</span>
              {customPrice && (
                <button type="button" className="text-xs text-muted-foreground underline"
                        onClick={resetPrice}>
                  {t("reset to defaults")}
                </button>
              )}
            </div>
            <p className="text-xs text-muted-foreground">
              {t("Costs are estimated at read time from the token counts every call reports — editing a price re-values past usage. Empty fields show the built-in defaults (DeepSeek’s current prices for deepseek-flash / deepseek-v4-pro); a model with no price counts tokens but no cost (local servers).")}
            </p>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
              <Field label={t("Input (cache miss)")} type="number"
                     value={priceValue("input")} placeholder={pricePlaceholder("input")}
                     onChange={(v) => setPrice("input", v)}
                     hint={t("$ per 1M prompt tokens, uncached.")} />
              <Field label={t("Input (cache hit)")} type="number"
                     value={priceValue("input_cached")} placeholder={pricePlaceholder("input_cached")}
                     onChange={(v) => setPrice("input_cached", v)}
                     hint={t("$ per 1M cached prompt tokens.")} />
              <Field label={t("Output")} type="number"
                     value={priceValue("output")} placeholder={pricePlaceholder("output")}
                     onChange={(v) => setPrice("output", v)}
                     hint={t("$ per 1M completion tokens (reasoning included).")} />
              <Field label={t("Peak multiplier (×)")} type="number"
                     value={priceValue("peak_multiplier")} placeholder={pricePlaceholder("peak_multiplier")}
                     onChange={(v) => setPrice("peak_multiplier", v)}
                     hint={t("2 for DeepSeek: peak hours 01:00–04:00 & 06:00–10:00 UTC, Mon–Fri. 1 = no peak pricing.")} />
            </div>
          </div>
        </CardContent>
      </Card>
      </div>

      <div id="sec-embeddings" className="scroll-mt-20">
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">{t("Embeddings (Patterns page)")}</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <Field label={t("Embed URL")} value={s.embed_url} placeholder={defaults?.embed_url}
                 onChange={(v) => set("embed_url", v)}
                 hint={t("llama.cpp: http://localhost:8081/v1/embeddings — Ollama: http://localhost:11434/api/embed. Empty disables embeddings.") + envHint("embed_url")} />
          <Field label={t("Embed model")} value={s.embed_model} placeholder={defaults?.embed_model}
                 onChange={(v) => set("embed_model", v)}
                 hint={t("Vector cache is keyed by this name.")} />
          <p className="text-xs text-warning">
            {t("Changing the embed model re-embeds every position on the next refresh (minutes with a local server); old vectors are kept but unused.")}
          </p>
        </CardContent>
      </Card>
      </div>

      <div id="sec-sync" className="scroll-mt-20">
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">{t("Automatic sync")}</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <label className="flex items-center gap-2">
            <input type="checkbox" className="size-5" checked={s.auto_sync_enabled}
                   onChange={(e) => set("auto_sync_enabled", e.target.checked)} />
            <span className="text-sm font-medium">{t("Fetch + analyze new games automatically")}</span>
          </label>
          <Field label={t("Interval (hours)")} type="number" value={String(s.auto_sync_interval_hours)}
                 placeholder={String(defaults?.auto_sync_interval_hours)}
                 onChange={(v) => set("auto_sync_interval_hours", Number(v))}
                 hint={t("1–168. Timer restarts on every sync, manual refresh included.")} />
          <Field label={t("Auto-coach (most recent games)")} type="number" value={String(s.auto_coach_last_n)}
                 placeholder={String(defaults?.auto_coach_last_n)}
                 onChange={(v) => set("auto_coach_last_n", Number(v))}
                 hint={t("0–10000. 0 turns the auto-coach off.")} />
          <p className="text-xs text-muted-foreground">
            {t("Every sync analyzes all new games locally (engine — free, fast), but the AI coach is only paid for the most recent ones: after each sync, debrief + moment explanations are generated for up to N new games, newest first. A first bulk import of thousands of games never queues thousands of debriefs — statistics, journey and drills cover everything regardless. The endpoint is probed once before the queue starts; unreachable means the sync stays complete, the queue is skipped. Older games keep the per-game Debrief button in the viewer, and the rest can be caught up with a raise of N. What is needed: the chat model configured and tested in the card above.")}
          </p>
          <p className="text-xs text-muted-foreground">
            {t("The server checks every minute and runs the same fetch + engine analysis as the refresh button. Takes effect without a restart. Applies to this session only — each account syncs on its own schedule.")}
          </p>
        </CardContent>
      </Card>
      </div>

      <div id="sec-storage" className="scroll-mt-20">
        <StorageCard days={s.purge_older_than_days} enabled={s.purge_enabled}
                     embeddings={s.purge_embeddings_enabled}
                     onDays={(v) => set("purge_older_than_days", v)}
                     onEnabled={(v) => set("purge_enabled", v)}
                     onEmbeddings={(v) => set("purge_embeddings_enabled", v)} />
      </div>

      <div id="sec-reference" className="scroll-mt-20">
        <ReferencePoolCard />
      </div>

      <div id="sec-opponents" className="scroll-mt-20">
        <OpponentsCard enabled={s.opponent_watch_enabled}
                       interval={s.opponent_watch_interval_hours}
                       onEnabled={(v) => set("opponent_watch_enabled", v)}
                       onInterval={(v) => set("opponent_watch_interval_hours", v)} />
      </div>

      <div id="sec-backups" className="scroll-mt-20">
        <BackupsCard enabled={s.backup_enabled}
                     interval={s.backup_interval_hours} keep={s.backup_keep}
                     onEnabled={(v) => set("backup_enabled", v)}
                     onInterval={(v) => set("backup_interval_hours", v)}
                     onKeep={(v) => set("backup_keep", v)} />
      </div>

      <div id="sec-database" className="scroll-mt-20">
        <DbCard />
      </div>

      <div id="sec-danger" className="scroll-mt-20">
        <DangerZoneCard user={user} displayName={profileName ?? null}
                        onSettingsReset={reload} />
      </div>

      <div className="flex items-center gap-2">
        <Button onClick={save} disabled={busy}>{busy ? t("saving…") : t("save")}</Button>
        {dirty && (
          <span className="flex items-center gap-1.5 text-xs text-warning">
            <span className="size-1.5 rounded-full bg-warning" aria-hidden="true" />
            {t("unsaved changes")}
          </span>
        )}
        <Button variant="outline" onClick={runTest} disabled={testing}>
          {testing ? t("testing…") : t("Test connection")}
        </Button>
        {msg && !err && <span className="text-sm text-success">{msg}</span>}
        {err && <span className="text-sm text-destructive">{err}</span>}
      </div>

      {test && (
        <Card>
          <CardContent className="pt-4 flex flex-col gap-1">
            <p className="text-sm">
              {t("Chat:")}{" "}
              {test.ok ? (
                <span className="text-success">
                  {t("ok — {model} @ {url} in {ms} ms", { model: test.model, url: test.llm_url, ms: test.ms ?? "—" })}
                </span>
              ) : (
                <span className="text-destructive">{test.error}</span>
              )}
            </p>
            <p className="text-sm">
              {t("Embeddings:")}{" "}
              {test.embeddings_ok === null ? (
                <span className="text-muted-foreground">{t("disabled")}</span>
              ) : test.embeddings_ok ? (
                <span className="text-success">{t("ok")}</span>
              ) : (
                <span className="text-destructive">{test.embeddings_error}</span>
              )}
            </p>
            <p className="text-xs text-muted-foreground">
              {t("Tests run against the saved settings — save first if you just edited.")}
            </p>
          </CardContent>
        </Card>
      )}
        </div>
      </div>
    </div>
  );
}
