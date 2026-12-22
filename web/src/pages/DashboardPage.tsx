import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { usePersistentState } from "@/lib/store";
import {
  LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer,
  BarChart, Bar, CartesianGrid, Cell, ReferenceArea, ReferenceLine,
  RadarChart, PolarGrid, PolarAngleAxis, PolarRadiusAxis, Radar,
} from "recharts";
import { api, LABELS, type Overview, type TrendPoint, type RatingTrend, type RepRow, type ErrorProfile, type Label, type TurningPoint, type SkillAxes, type Progress, type OpeningCoach, type OpeningCoachRepeat, type Cascades, type RatingLeakage, type OpeningBook, type PlatformRating } from "@/lib/api";
import { OpeningRepeatPeek, repeatColor, repeatToMove } from "@/components/viewer/OpeningMistake";
import { PlyHoverPreview } from "@/components/viewer/PlyPeek";
import { KIND_COLOR } from "@/components/viewer/chart";
import { TimeClassIcon } from "@/components/TimeClassBadge";
import { Segmented, ToggleSet, type SegOpt } from "@/components/Segmented";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { StatTile } from "@/components/StatTile";
import { Def, How } from "@/components/How";
import { Button } from "@/components/ui/button";
import { Tooltip as UiTooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import {
  Table, TableBody, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import { Swords, Trophy, Crown, Target, Gauge, AlertTriangle, Sparkles } from "lucide-react";
import { registerFr, useLocale, useT } from "@/lib/i18n";
import { formatDate } from "@/lib/date";

// the t() callback, for module-level option builders called from a component
type Tx = (en: string, vars?: Record<string, string | number>) => string;

// page-local FR entries (shared glossary keys reused verbatim)
registerFr({
  // segmented controls + window chips
  "time window": "période",
  window: "période",
  all: "toutes",
  speed: "cadence",
  "rolling window": "fenêtre glissante",
  "✕ reset view": "✕ réinitialiser la vue",
  "reset time class, window, elo class and skill axes to their defaults":
    "rétablir la cadence, la période, la catégorie Elo et les axes de jeu par défaut",
  // headline KPIs
  "errors / game": "erreurs / partie",
  "best move %": "% de meilleur coup",
  "accuracy (lichess formula)": "précision (formule lichess)",
  "not computed": "non calculée",
  "the whole page follows these filters": "toute la page suit ces filtres",
  "speed + window narrow every card below; the window counts your last N months of games, not calendar months.":
    "cadence + période restreignent toutes les cartes ci-dessous ; la période compte vos N derniers mois de parties, pas les mois civils.",
  "accuracy / accuracy (lichess formula)": "précision / précision (formule lichess)",
  "your average game — White and Black counted equally — computed locally from the engine pass; open any game and its \"how to read this\" for the exact formula.":
    "votre partie moyenne — blancs et noirs comptés pareil — calculée localement à partir du passage du moteur ; ouvrez n'importe quelle partie et son « comment lire ceci » pour la formule exacte.",
  "share of all your moves where you played Stockfish's top choice.":
    "part de vos coups où vous avez joué le premier choix de Stockfish.",
  "big errors only (inaccuracies excluded), per game.":
    "grosses erreurs seulement (imprécisions exclues), par partie.",
  "chess.com rating": "Elo chess.com",
  "lichess rating": "Elo lichess",
  "{tc} · {n} games": "{tc} · {n} parties",
  "chess.com rating / lichess rating": "Elo chess.com / Elo lichess",
  "the rating each platform publishes for you today — the time class you play most there, fetched live and cached 6 h.":
    "le Elo que chaque plateforme publie pour vous aujourd'hui — la cadence la plus jouée dessus, récupéré en direct et mis en cache 6 h.",
  // headline KPI subs
  "{w}W {d}D {l}L · {p}%": "{w}V {d}N {l}D · {p} %",
  "white {w} · black {b}": "blancs {w} · noirs {b}",

  // week-over-week progress strip
  accuracy: "précision",
  "errors/game": "erreurs/partie",
  "one-ply misses/game": "coups à 1 ply manqués/partie",
  score: "score",
  "this week vs last": "cette semaine vs la précédente",
  "(last 7 days with games vs the 7 before)":
    "(7 derniers jours avec parties vs les 7 d'avant)",
  "{n} games": "{n} parties",
  "{label}: {cur} now vs {prev} ({win})": "{label} : {cur} maintenant vs {prev} ({win})",

  // dynamic values fed to t() from data: classes, colors, phases, engine
  // labels, turning-point kinds, leakage bands, skill axes (see stats.py)
  rating: "Elo",
  white: "blancs", black: "noirs",
  opening: "ouverture", middlegame: "milieu de partie", endgame: "finale",
  "missed win": "gain manqué",
  blunder: "gaffe", mistake: "erreur",
  "vs much stronger": "nettement plus fort",
  "vs stronger": "plus fort",
  even: "à égalité",
  "vs weaker": "plus faible",
  "vs much weaker": "nettement plus faible",
  tactics: "tactique",
  "blunders per 100 moves — lower is better": "gaffes pour 100 coups — plus bas vaut mieux",
  consistency: "régularité",
  "inaccuracies per 100 moves — lower is better": "imprécisions pour 100 coups — plus bas vaut mieux",
  "engine vision": "vision du moteur",
  "best/brilliant moves per 100 — higher is better": "meilleurs coups / magnifiques pour 100 — plus haut vaut mieux",
  "time management": "gestion du temps",
  "big errors per 100 moves made with <30s left — lower is better": "grosses erreurs pour 100 coups joués avec moins de 30 s — plus bas vaut mieux",
  "holding wins": "conserver les gains",
  "per 100 moves: how often a >=65% position was weakened by 3+ points without the move itself being an error — lower is better":
    "pour 100 coups : à quelle fréquence une position à ≥65 % a été affaiblie de 3 points ou plus sans que le coup lui-même soit une erreur — plus bas vaut mieux",
  "opening soundness": "solidité des ouvertures",
  "blunders+mistakes per 100 moves in the first 8 moves — lower is better": "gaffes+erreurs pour 100 coups sur les 8 premiers coups — plus bas vaut mieux",
  "endgame technique": "technique de finale",
  "blunders+mistakes per 100 moves with <16 pieces — lower is better": "gaffes+erreurs pour 100 coups avec moins de 16 pièces — plus bas vaut mieux",

  // engine label names (same values as the viewer components; last-wins merge)
  Blunder: "Gaffe", Mistake: "Erreur", Inaccuracy: "Imprécision", Dubious: "Douteux",
  Good: "Bon", Excellent: "Excellent", Best: "Meilleur", Brilliant: "Magnifique",
  blunders: "gaffes", mistakes: "erreurs",
  opponent: "adversaire",
  "lichess-formula accuracy — the lila formula recomputed locally from our engine evaluations, not a number published by lichess":
    "précision formule lichess — la formule lila recalculée localement sur nos évaluations moteur, pas un chiffre publié par lichess",
  "lichess formula": "formule lichess",

  // real-elo card
  "real elo — {cl}, last 3 months": "Elo réel — {cl}, 3 derniers mois",
  "no rated {cl} games in this window": "aucune partie classée en {cl} sur cette période",
  "best estimate": "meilleure estimation",
  "best estimate · probably between {lo} and {hi}": "meilleure estimation · probablement entre {lo} et {hi}",
  "elo replay": "rejeu Elo",
  "We re-played your last 3 months game by game with a standard Elo calculator (K=20: each game moves the number up to ~20 points). It tracks how the results would have moved a rating starting from your first posted rating.":
    "Nous avons rejoué vos 3 derniers mois coup par coup avec un calculateur Elo standard (K=20 : chaque partie déplace le chiffre d’environ 20 points au maximum). Il montre comment les résultats auraient fait évoluer un Elo partant de votre première note publiée.",
  "performance": "performance",
  "A classic chess 'performance rating': average opponent rating, shifted by how well you scored against them. Score 50% → it equals the opponent average; +10% adds ~40 points.":
    "Une « performance » d’échecs classique : la note moyenne des adversaires, corrigée par votre score contre eux. 50 % → égal à la moyenne des adversaires ; +10 % ajoute environ 40 points.",
  "chess.com now": "chess.com aujourd’hui",
  "The rating chess.com itself shows for you today (from your most recent ingested game).":
    "Le Elo que chess.com affiche pour vous aujourd’hui (d’après votre partie la plus récemment importée).",
  "peak": "record",
  "Your all-time highest chess.com {cl}rating seen in your imported games. Not windowed — your whole history counts, even outside these 3 months.":
    "Votre meilleur Elo chess.com {cl}de tous les temps dans les parties importées. Sans filtre de période — tout votre historique compte, même hors de ces 3 mois.",
  "last 3 months": "3 derniers mois",
  "{n} games · {w}W {d}D {l}L vs avg {avg}": "{n} parties · {w}V {d}N {l}D contre une moyenne de {avg}",
  "Every rated game of this type from the last 3 months (a rolling window — it re-computes each time you open the dashboard), the average rating of the opponents you faced.":
    "Toutes vos parties classées de ce type des 3 derniers mois (fenêtre glissante — recalculée à chaque ouverture du tableau de bord), la note moyenne des adversaires rencontrés.",
  "all-time peaks by game type:": "records absolus par catégorie de partie :",
  "Our own rating for you, computed from who you faced and what you scored — chess.com's number is not an input. It answers: \"what rating would let you expect to score exactly the {pct}% you actually scored against these opponents?\" The 95% interval is how precise that answer is — wide means few games.":
    "Notre propre estimation de votre Elo, calculée à partir des adversaires rencontrés et de vos scores — le chiffre de chess.com n’est pas une donnée d’entrée. Elle répond à : « quel Elo permettrait d’espérer exactement les {pct} % que vous avez réellement marqués contre ces adversaires ? » L’intervalle à 95 % indique la précision de la réponse — large = peu de parties.",
  "the range your true strength probably sits in given only these games; it narrows as you play more.":
    "la fourchette où se situe probablement votre vrai niveau, au vu de ces seules parties ; elle se resserre à mesure que vous jouez.",

  // rating chart card
  "rating — posted vs our Elo model": "Elo — publié vs notre modèle Elo",
  "accuracy-implied": "déduite de la précision",
  "no games in window": "aucune partie sur cette période",
  "our Elo": "notre Elo",
  "two lines": "les deux courbes",
  "our Elo replay: starting from your first posted rating, every game is re-scored (K=20) against the opponent ratings from the same games. It should hug the posted line — where they split, the site adjusted something outside your games, or a game was rated oddly.":
    "notre rejeu Elo : à partir de votre première note publiée, chaque partie est renotée (K=20) contre les notes des adversaires des mêmes parties. Elle devrait épouser la courbe publiée — là où elles divergent, le site a ajusté quelque chose hors de vos parties, ou une partie a été notée bizarrement.",
  "the rating chess.com posted after each of your games.":
    "le Elo que chess.com a publié après chacune de vos parties.",
  "the rating your accuracy level typically corresponds to at this field of opponents — fitted over their rated games on your main platform, not just the window; shown only when accuracy actually tracks rating.":
    "le Elo correspondant normalement à votre niveau de précision face à ce plateau d’adversaires — ajusté sur leurs parties classées sur votre plateforme principale, pas seulement la période ; affiché seulement quand la précision suit vraiment le Elo.",
  "same games, two scoring formulas (chess.com-style vs lichess-style); they move together — a trend you see in both is real.":
    "mêmes parties, deux formules de notation (type chess.com vs type lichess) ; elles bougent ensemble — une tendance visible sur les deux est réelle.",
  "grey line": "courbe grise",
  "coloured line": "courbe en couleur",
  "dashed band": "bande pointillée",

  // skill profile card
  "skill profile — {n} games": "profil de jeu — {n} parties",
  "your average game, each axis rescaled between your own worst (0) and best (100) game; games with fewer than 8 of your moves are ignored":
    "votre partie moyenne, chaque axe réétalonné entre votre pire partie (0) et votre meilleure (100) ; les parties de moins de 8 de vos coups sont ignorées",
  "is it improving? monthly averages per skill": "progressez-vous ? moyennes mensuelles par axe",
  "lower = better for these; a line bending down = the weakness is shrinking":
    "plus bas vaut mieux ici ; une courbe qui plonge = la faiblesse se réduit",
  "{m} · {n} games": "{m} · {n} parties",
  "{v}/100 · avg {avg} · best {best}": "{v}/100 · moy. {avg} · record {best}",
  "each axis": "chaque axe",
  "one measurable habit (hover the chips on the right card for exact definitions): how often you blunder, how often the engine's best move was one ply away and you still missed it, how well you convert winning positions, etc.":
    "une habitude mesurable (survolez les pastilles de la carte de droite pour les définitions exactes) : à quelle fréquence vous gaffez, à quelle fréquence le meilleur coup du moteur était à un ply et vous l’avez manqué, comment vous convertissez les positions gagnantes, etc.",
  "the scale": "l’échelle",
  "0–100 between your OWN games, not other players: 0 is your worst game in the window on that axis, 100 your best. A flat spot is your weakest habit; the raw averages sit in the tooltip.":
    "0–100 entre vos PROPRES parties, pas d’autres joueurs : 0 est votre pire partie de la période sur cet axe, 100 votre meilleure. Un point bas est votre habitude la plus faible ; les moyennes brutes sont dans l’infobulle.",

  // turning points card
  "turning points — your costliest moves": "moments-charnières — vos coups les plus coûteux",
  "no errors in window": "aucune erreur sur cette période",
  "−{p}% win chance": "−{p} % de chances de victoire",
  "every blunder/mistake plus quiet moves that gave up a winning position (\"missed win\") — sorted by win chance lost; click a card to open the coach view of that game":
    "chaque gaffe/erreur plus les coups tranquilles qui ont abandonné une position gagnante (« gain manqué ») — triés par chances de victoire perdues ; cliquez sur une carte pour ouvrir la vue coach de cette partie",

  // accuracy over time card
  "accuracy over time": "précision dans le temps",
  "one point per month": "un point par mois",
  "the mean accuracy of the games you played that month — a quiet month still gets its point; months with few games bounce more.":
    "la précision moyenne des parties jouées ce mois-ci — un mois calme a quand même son point ; les mois avec peu de parties bougent plus.",

  // accuracy — chess.com posted vs our accuracy
  "accuracy — chess.com posted vs our accuracy": "précision — chess.com publié vs la nôtre",
  "posted − ours": "publié − nous",
  "our accuracy": "notre précision",
  "one dot per game where chess.com published its accuracy — grey = chess.com's posted number, coloured = our chess.com-style formula recomputed on that same game.":
    "un point par partie où chess.com a publié sa précision — gris = le chiffre publié par chess.com, coloré = notre formule type chess.com recalculée sur cette même partie.",
  "our chess.com-style formula recomputed on the same games from the engine pass — it should hug the posted line; the gap is computed on the matched games only.":
    "notre formule type chess.com recalculée sur les mêmes parties à partir du passage moteur — elle doit épouser la courbe publiée ; l’écart est calculé sur les seules parties où les deux valeurs existent.",
  "only chess.com publishes a per-game accuracy; lichess' API gives none, so its games have no grey line (our lichess-style formula is computed locally below).":
    "seul chess.com publie une précision par partie ; l’API de lichess n’en donne aucune, donc ses parties n’ont pas de courbe grise (notre formule type lichess est calculée localement plus bas).",

  // accuracy by platform
  "accuracy by platform": "précision par plateforme",
  "the mean accuracy of your games that month, split by the site they were played on — same formula on both sides, so a gap reflects how you play there (pool, format, habits), not the scorer.":
    "la précision moyenne de vos parties ce mois-ci, réparties selon le site où elles ont été jouées — même formule des deux côtés, donc un écart reflète votre façon de jouer là-bas (adversaires, format, habitudes), pas le barème.",
  "few games": "peu de parties",
  "a platform line with 1–2 games that month swings hard; hover a point to read the values.":
    "une courbe avec 1–2 parties ce mois-là bouge beaucoup ; survolez un point pour lire les valeurs.",

  // move quality distribution card
  "move quality distribution": "répartition des coups par qualité",
  "what's counted": "ce qui est compté",
  "every single move of every game in the window, bucketed by the engine label it earned (green = the engine agreed, red/orange = it didn't). Counts, not percentages — a long window just makes every bar longer.":
    "chaque coup de chaque partie de la période, classé par l’étiquette du moteur qu’il a méritée (vert = le moteur a validé, rouge/orange = non). Des effectifs, pas des pourcentages — une longue période allonge simplement toutes les barres.",
  "why it matters": "pourquoi c’est utile",
  "the shape of the pile is the diagnosis: a tall excellent/good column with a fat blunder spike means solid play that occasionally collapses; a wide inaccuracy base means small leaks all game.":
    "la forme du tas fait le diagnostic : une haute colonne excellent/bon avec un gros pic de gaffes = un jeu solide qui craque parfois ; une large base d’imprécisions = de petites fuites toute la partie.",

  // clock pressure card
  "error rate under clock pressure": "taux d’erreur sous pression de l’horloge",
  "no clock data": "aucune donnée d’horloge",
  "big errors/ply": "grosses erreurs/coup",
  "the bars": "les barres",
  "your error rate per speed of play: of all the moves you made with that much clock left, how big a share were blunders or mistakes. Buckets: under 10 s, 10–30 s, over 30 s.":
    "votre taux d’erreur selon la vitesse de jeu : sur tous les coups joués avec autant de temps restante, quelle part étaient des gaffes ou des erreurs. Tranches : moins de 10 s, 10–30 s, plus de 30 s.",
  "reading it": "lecture",
  "only real if one bucket is clearly higher than the others — a flat set means your errors are about position difficulty, not the clock.":
    "significatif seulement si une tranche dépasse nettement les autres — un plateau signifie que vos erreurs viennent de la difficulté de la position, pas de l’horloge.",

  // big errors by phase card
  "big errors by game phase": "grosses erreurs par phase de jeu",
  "no data": "aucune donnée",
  "phases are counted by material, not move number: opening while 28+ pieces are on the board, endgame below 16 · red = blunder, orange = mistake":
    "les phases se comptent au matériel, pas au numéro de coup : ouverture tant qu’il y a 28 pièces ou plus sur l’échiquier, finale en dessous de 16 · rouge = gaffe, orange = erreur",

  // repertoire table
  "repertoire (as played)": "répertoire (tel que joué)",
  games: "parties",
  expected: "attendu",
  "err/game": "err./partie",
  "leaves book": "sort du livre",
  "in book": "dans le livre",
  "ply {n}": "coup {n}",
  "{w}W/{b}B": "{w}V/{b}N",
  "↔ swipe the table sideways for the rest of the columns":
    "↔ faites glisser le tableau sur le côté pour le reste des colonnes",
  "one row per opening": "une ligne par ouverture",
  "games you actually reached it in, as White and Black split; score = points per game (win 100 / draw 50).":
    "les parties où vous l’avez réellement atteinte, réparties blancs/noirs ; score = points par partie (victoire 100 / nulle 50).",
  "chess.com-style accuracy": "précision à la chess.com",
  "acc": "préc.",
  "lichess": "lichess",
  "blunders+mistakes per game here — compare across rows to find the openings where you actually lose points.":
    "gaffes+erreurs par partie ici — comparez les lignes pour trouver les ouvertures où vous perdez vraiment des points.",
  "the move number where your games usually stop following the named theory line — \"in book\" means you never left it inside the book's depth. Where you leave theory is where your real repertoire starts.":
    "le numéro de coup où vos parties cessent généralement de suivre la ligne théorique nommée — « dans le livre » signifie que vous ne l’avez jamais quittée dans sa profondeur. Là où vous quittez la théorie commence votre vrai répertoire.",

  // opening coach card
  "opening coach — first thing you get wrong": "coach d’ouvertures — votre première erreur",
  "go wrong": "dérive",
  "repeat error": "coup répété",
  "repeat error · ×n": "coup répété · ×n",
  "the move you repeat getting wrong here": "le coup que vous rejouez faux ici",
  "the exact move you keep playing wrong here, and how many games you've now played it wrong — a repeated one-move mistake is pure memory, not tactics: fix it once.":
    "le coup exact que vous continuez à jouer faux ici, et le nombre de parties où vous l’avez déjà joué faux — une erreur d’un coup répétée est pure mémoire, pas tactique : corrigez-la une fois.",
  "move {n}: you played {san} {c}× ({from}→{to})": "coup {n} : vous avez joué {san} {c}× ({from}→{to})",
  "instead": "à la place",
  "the engine's move instead": "le coup du moteur à la place",
  "what the engine wants in that spot; avg loss = how much win chance the wrong move costs on average.":
    "ce que veut le moteur à cet endroit ; perte moy. = ce que le mauvais coup coûte en chances de victoire en moyenne.",
  "avg loss": "perte moy.",
  "open the opening documentation": "ouvrir la documentation de l’ouverture",
  "the board": "l’échiquier",
  "hover the move to see the position before it (the move you played in its label colour, the engine's better move as the green arrow). Click for the full board, how you got there and the engine line.":
    "survolez le coup pour voir la position avant celui-ci (le coup joué dans la couleur de son étiquette, le meilleur coup du moteur en flèche verte). Cliquez pour l’échiquier complet, la séquence jusqu’ici et la ligne du moteur.",
  "click to see the position and the engine's move": "clic pour voir la position et le coup du moteur",
  "lines with ≥{n} games, ranked by how often you repeat the same first error.":
    "lignes avec au moins {n} parties, classées par fréquence de répétition de la même première erreur.",

  // opening book card
  "opening book — what I actually play (first {n} moves)": "livre d’ouvertures — ce que je joue vraiment (les {n} premiers coups)",
  "{n} fix": "{n} correction",
  "a move you almost always play here is a blunder/mistake — the book plays the engine's move instead":
    "un coup que vous jouez presque toujours ici est une gaffe/erreur — le livre joue le coup du moteur à la place",
  "share of your games in this line that followed the book moves":
    "part de vos parties dans cette ligne qui ont suivi les coups du livre",
  "across ALL your openings you play {san} here in {all_of} games and {all_err} of them are mistakes — instead: {rec_san}{extra}":
    "dans TOUTES vos ouvertures vous jouez {san} ici dans {all_of} parties et {all_err} sont des erreurs — à la place : {rec_san}{extra}",
  " (in this line: {p}/{of})": " (dans cette ligne : {p}/{of})",
  "you play {san} in {follows}/{of} of these games": "vous jouez {san} dans {follows}/{of} de ces parties",
  "book compliance {p}%": "conformité au livre {p} %",
  "your modal move per position across ≥{n}-game lines;":
    "votre coup modal par position sur les lignes d’au moins {n} parties ;",
  amber: "ambre",
  " = a position you reached at least twice (counted across all your openings), where your usual move there is a mistake or blunder over half the time — the arrow shows the engine's move instead. Lines with a fix first, then worst compliance.":
    " = une position atteinte au moins deux fois (comptées sur toutes vos ouvertures) où votre coup habituel est une erreur ou une gaffe plus de la moitié du temps — la flèche montre le coup du moteur à la place. D’abord les lignes avec une correction, puis les moins conformes.",
  "acc · lichess": "préc. · lichess",
  "your average accuracy in just this line, on each scale.":
    "votre précision moyenne dans cette seule ligne, sur chaque échelle.",
  "share of your games in this line where you committed at least one blunder or mistake (inaccuracies don't count as going wrong).":
    "part de vos parties dans cette ligne où vous avez commis au moins une gaffe ou erreur (les imprécisions ne comptent pas comme une dérive).",

  // error cascades card
  "error cascades — my errors cluster": "avalanches d’erreurs — mes erreurs se suivent",
  "of your errors are followed by another of your errors within the next 2 moves — vs {p}% after a clean move":
    "de vos erreurs sont suivies d’une autre de vos erreurs dans les 2 coups suivants — contre {p} % après un coup propre",
  "×{r} clustering right after a mistake or blunder. Mixed signal: partly tilt, partly the position genuinely getting sharper after a blunder — but the next move after an error is where to be most careful. ({em} error moves, {cm} clean moves in this window)":
    "×{r} de regroupement juste après une erreur ou une gaffe. Signal mixte : en partie du tilt, en partie la position qui devient réellement plus tendue après une gaffe — mais le coup suivant une erreur est celui où il faut être le plus prudent. ({em} coups d’erreur, {cm} coups propres sur cette période)",

  // rating leakage card
  "rating leakage — score vs expectation": "fuite de points — score vs attente",
  "standard Elo expectation from the rating gap (K-free: pure pre-game odds). A big negative on \"vs weaker\" = points leaking to games you should convert. ({n} rated games)":
    "attente Elo standard issue de l’écart de notes (sans K : pures probabilités d’avant-partie). Un gros négatif contre « plus faible » = des points qui fuient vers des parties que vous devriez convertir. ({n} parties classées)",

  // stage progression card
  "avg win-chance loss across the game (move 1 → end)": "perte moyenne de chances de victoire au fil de la partie (coup 1 → fin)",
  "avg win-chance loss": "perte moyenne de chances de victoire",
  "the line": "la courbe",
  "averaged over all your games in the window: how much win chance you give up per move in each 10-move stretch. Move numbers, not phases — every game is stretched onto the same axis, so short games only reach the left part.":
    "moyenne sur toutes vos parties de la période : combien de chances de victoire vous abandonnez par coup sur chaque tranche de 10 coups. Des numéros de coup, pas des phases — chaque partie est étirée sur le même axe, donc les parties courtes n’atteignent que la partie gauche.",
  "a hump late in the line = the tiredness/endgame pattern; a spike at move 1–8 is an opening-memory hole. Flat and low = the damage isn't concentrated anywhere.":
    "une bosse en fin de courbe = le pattern fatigue/finale ; un pic aux coups 1–8 est un trou de mémoire d’ouverture. Plate et bas = les dégâts ne sont concentrés nulle part.",
});

const TC = ["all", "bullet", "blitz", "rapid"];
// segmented option builders: labels are user-visible, so t() runs at the call
// site inside the component, not in a module constant
const windowOpts = (t: Tx): SegOpt[] => [0, 1, 3, 6].map((m) => ({
  v: String(m), label: m === 0 ? t("all") : `${m}m`, title: t("time window"),
}));
const speedOpts = (t: Tx): SegOpt[] => TC.map((c) => ({
  v: c, label: t(c), icon: <TimeClassIcon timeClass={c} size={12} />,
}));
// line palette for multi-axis charts (theme-agnostic, matches KIND colors + accents)
const SER = ["var(--error)", "var(--warning)", "var(--primary)", "var(--success)", "#149fbf", "#8f6f1f", "#e8722c"];
const AXES_ON_DEFAULT = ["tactics", "consistency", "conversion"];
// the user only plays rapid/blitz/bullet — daily games are noise, dropped
// from every rating aggregate (points, estimates, peaks) via the API
const RATING_EXCLUDE = ["daily"];

function monthKey(ms: number, locale: string): string {
  return new Date(ms).toLocaleDateString(locale, { month: "short", year: "2-digit" });
}

function monthLabel(key: string, locale: string): string {
  const [y, m] = key.split("-");
  return new Date(Number(y), Number(m) - 1, 1)
    .toLocaleDateString(locale, { month: "short", year: "2-digit" });
}

function Term({ label, tip, value }: { label: string; tip: string; value: ReactNode }) {
  return (
    <div className="flex flex-col">
      <UiTooltip>
        <TooltipTrigger asChild>
          <span className="text-xs uppercase tracking-wide text-muted-foreground underline decoration-dotted underline-offset-4 cursor-help">
            {label}
          </span>
        </TooltipTrigger>
        <TooltipContent>{tip}</TooltipContent>
      </UiTooltip>
      <span className="font-medium">{value}</span>
    </div>
  );
}

// week-over-week: current 7-day window vs the previous one, anchored on the
// newest game. errors_per_game is lower-is-better (hence the sign flip).
const DELTA_SPEC: { k: string; label: string; unit: string; higherBetter: boolean }[] = [
  { k: "accuracy", label: "accuracy", unit: "", higherBetter: true },
  { k: "lichess_accuracy", label: "lichess formula", unit: "", higherBetter: true },
  { k: "errors_per_game", label: "errors/game", unit: "", higherBetter: false },
  { k: "depth1_per_game", label: "one-ply misses/game", unit: "", higherBetter: false },
  { k: "score_pct", label: "score", unit: "%", higherBetter: true },
];

function ProgressCard({ prog }: { prog: Progress }) {
  const t = useT();
  const locale = useLocale();
  const { current, previous, delta } = prog;
  if (!current || !previous || !delta) return null;
  const fmtDate = (ms: number) =>
    new Date(ms).toLocaleDateString(locale, { month: "short", day: "numeric" });
  const win = `${fmtDate(current.from_utc)}–${fmtDate(current.to_utc)}`;
  const prevWin = `${fmtDate(previous.from_utc)}–${fmtDate(previous.to_utc)}`;
  return (
    <Card>
      <CardContent className="p-3 flex items-center gap-4 flex-wrap text-sm">
        <span className="text-xs uppercase tracking-wide text-muted-foreground">
          {t("this week vs last")}
        </span>
        <span className="text-xs text-muted-foreground -ml-2">
          {t("(last 7 days with games vs the 7 before)")}
        </span>
        {DELTA_SPEC.map(({ k, label, unit, higherBetter }) => {
          const d = delta[k];
          if (d == null) return null;
          const good = higherBetter ? d > 0 : d < 0;
          const color = d === 0 ? "var(--muted-foreground)"
            : good ? "var(--success)" : "var(--error)";
          const sign = d > 0 ? "+" : "";
          return (
            <span key={k}
                  title={t("{label}: {cur} now vs {prev} ({win})", {
                    label: t(label),
                    cur: String((current as unknown as Record<string, unknown>)[k] ?? "—"),
                    prev: String((previous as unknown as Record<string, unknown>)[k] ?? "—"),
                    win: prevWin,
                  })}
                  className="flex items-baseline gap-1">
              <span className="font-mono font-bold" style={{ color }}>
                {sign}{d.toFixed(1)}{unit}
              </span>
              <span className="text-xs text-muted-foreground">{t(label)}</span>
            </span>
          );
        })}
        <span className="ml-auto text-xs text-muted-foreground">
          {win}: {t("{n} games", { n: current.games })} ({t("{n} games", { n: previous.games })} {prevWin})
        </span>
      </CardContent>
    </Card>
  );
}

export function DashboardPage({ user, onOpen, onOpenOpening }: {
  user: string;
  onOpen: (id: number, focusPly?: number | null) => void;
  onOpenOpening?: (eco: string, name: string) => void;
}) {
  const t = useT();
  const locale = useLocale();
  const [ov, setOv] = useState<Overview | null>(null);
  const [trend, setTrend] = useState<TrendPoint[]>([]);
  const [rating, setRating] = useState<RatingTrend | null>(null);
  const [elo3m, setElo3m] = useState<RatingTrend | null>(null);
  const [rep, setRep] = useState<RepRow[]>([]);
  const [err, setErr] = useState<ErrorProfile | null>(null);
  const [tp, setTp] = useState<TurningPoint[]>([]);
  const [axes, setAxes] = useState<SkillAxes | null>(null);
  const [prog, setProg] = useState<Progress | null>(null);
  const [ocoach, setOcoach] = useState<OpeningCoach | null>(null);
  const [repeatPeek, setRepeatPeek] = useState<OpeningCoachRepeat | null>(null);
  const [repeatHover, setRepeatHover] = useState<{ repeat: OpeningCoachRepeat; rect: DOMRect } | null>(null);
  const repeatHoverTimer = useRef<number | null>(null);
  // hovering a repeat move shows a miniature board (same behaviour as the
  // ply chips on the game page); scrolling or leaving hides it
  function hoverRepeat(r: OpeningCoachRepeat, el: HTMLElement) {
    clearTimeout(repeatHoverTimer.current ?? undefined);
    const rect = el.getBoundingClientRect();
    repeatHoverTimer.current = window.setTimeout(() => setRepeatHover({ repeat: r, rect }), 120);
  }
  function endRepeatHover() {
    clearTimeout(repeatHoverTimer.current ?? undefined);
    repeatHoverTimer.current = null;
    setRepeatHover(null);
  }
  useEffect(() => {
    const onScroll = () => setRepeatHover(null);
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      clearTimeout(repeatHoverTimer.current ?? undefined);
    };
  }, []);
  const [tilt, setTilt] = useState<Cascades | null>(null);
  const [leak, setLeak] = useState<RatingLeakage | null>(null);
  const [book, setBook] = useState<OpeningBook | null>(null);
  // view filters survive a refresh (localStorage-mirrored)
  const [axesOn, setAxesOn] = usePersistentState("chessstats.dash.axes", AXES_ON_DEFAULT);
  const [tc, setTc] = usePersistentState("chessstats.dash.tc", "rapid");
  const [eloCl, setEloCl] = usePersistentState("chessstats.dash.elo_class", "rapid");
  const [months, setMonths] = usePersistentState("chessstats.dash.months", 0);
  const [err2, setErr2] = useState<string | null>(null);
  const [plat, setPlat] = useState<PlatformRating[] | null>(null);

  useEffect(() => {
    api.overview(user).then(setOv).catch((e) => setErr2(String(e)));
    api.openings(user, 15).then(setRep).catch(() => {});
    api.errors(user).then(setErr).catch(() => {});
    api.skillAxes(user).then(setAxes).catch(() => {});
    api.openingCoach(user).then(setOcoach).catch(() => {});
    api.platformRatings(user).then(setPlat).catch(() => {});
  }, [user]);
  useEffect(() => {
    api.ratingTrend(user, 3, eloCl === "all" ? undefined : eloCl, RATING_EXCLUDE).then(setElo3m).catch(() => {});
  }, [user, eloCl]);
  useEffect(() => {
    api.accuracyTrend(user, months, tc === "all" ? undefined : tc).then(setTrend).catch(() => {});
    api.ratingTrend(user, months, tc === "all" ? undefined : tc, RATING_EXCLUDE).then(setRating).catch(() => {});
    api.turningPoints(user, months, tc === "all" ? undefined : tc, 24).then(setTp).catch(() => {});
    api.progress(user, tc === "all" ? undefined : tc).then(setProg).catch(() => {});
    api.cascades(user, months, tc === "all" ? undefined : tc).then(setTilt).catch(() => {});
    api.ratingLeakage(user, months, tc === "all" ? undefined : tc).then(setLeak).catch(() => {});
    api.book(user, months, 5, tc === "all" ? undefined : tc).then(setBook).catch(() => {});
  }, [user, months, tc]);

  // monthly accuracy for SELF (one point per calendar month, avg of games)
  const monthly = useMemo(() => {
    const byMonth = new Map<string, { acc: number[]; lacc: number[]; n: number }>();
    for (const pt of trend) {
      const k = monthKey(pt.start_utc, locale);
      const e = byMonth.get(k) ?? { acc: [], lacc: [], n: 0 };
      e.acc.push(pt.accuracy); e.n += 1;
      if (pt.lichess_accuracy != null) e.lacc.push(pt.lichess_accuracy);
      byMonth.set(k, e);
    }
    return [...byMonth.entries()].map(([month, v]) => ({
      month, accuracy: +(v.acc.reduce((a, b) => a + b, 0) / v.acc.length).toFixed(1),
      lichess_accuracy: v.lacc.length
        ? +(v.lacc.reduce((a, b) => a + b, 0) / v.lacc.length).toFixed(1) : undefined,
      games: v.n,
    }));
  }, [trend, locale]);

  // chess.com games with a posted accuracy: per-game points of both numbers
  // on the SAME matched games, plus the overall posted-minus-ours gap
  const postedAcc = useMemo(() => {
    const matched = trend.filter((p) => p.source === "chesscom" && p.posted_accuracy != null);
    const gaps = matched.map((p) => (p.posted_accuracy as number) - p.accuracy);
    return {
      series: matched.map((p) => ({
        start_utc: p.start_utc,
        posted: p.posted_accuracy as number,
        accuracy: p.accuracy,
        diff: +((p.posted_accuracy as number) - p.accuracy).toFixed(1),
      })),
      nPosted: gaps.length,
      gap: gaps.length ? +(gaps.reduce((a, b) => a + b, 0) / gaps.length).toFixed(1) : null,
    };
  }, [trend]);

  // monthly accuracy split by the platform the games were played on
  const platMonthly = useMemo(() => {
    const byMonth = new Map<string, { chesscom: number[]; lichess: number[] }>();
    for (const pt of trend) {
      const k = monthKey(pt.start_utc, locale);
      const e = byMonth.get(k) ?? { chesscom: [], lichess: [] };
      if (pt.source === "lichess") e.lichess.push(pt.accuracy);
      else e.chesscom.push(pt.accuracy);
      byMonth.set(k, e);
    }
    return [...byMonth.entries()].map(([month, v]) => ({
      month,
      chesscom: v.chesscom.length
        ? +(v.chesscom.reduce((a, b) => a + b, 0) / v.chesscom.length).toFixed(1) : undefined,
      lichess: v.lichess.length
        ? +(v.lichess.reduce((a, b) => a + b, 0) / v.lichess.length).toFixed(1) : undefined,
    }));
  }, [trend, locale]);

  const labelOrder = ["brilliant", "best", "excellent", "good", "inaccuracy", "mistake", "blunder"] as Label[];
  const taxonomy = labelOrder
    .map((l) => ({ label: l, name: t(LABELS[l].name), n: ov?.label_counts[l] ?? 0, fill: LABELS[l].bg }))
    .filter((x) => x.n > 0);

  const clock = err?.by_clock.filter((b) => b.bucket !== "no_clock") ?? [];
  const stage = err?.by_game_stage.map((s) => ({
    ...s, name: `${Math.floor(s.start_ply / 2) + 1}–${Math.floor(s.start_ply / 2) + 10}`,
  })) ?? [];

  return (
    <div className="max-w-6xl mx-auto p-4 flex flex-col gap-4">
      {/* headline stats */}
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-7 gap-3">
        <StatTile label={t("games")} value={String(ov?.games ?? "—")} Icon={Swords} color="var(--chart-1)"
              sub={ov ? t("{w}W {d}D {l}L · {p}%", { w: ov.wins, d: ov.draws, l: ov.losses, p: ov.score_pct }) : undefined} />
        {(["chesscom", "lichess"] as const).map((src) => {
          const p = plat?.find((x) => x.source === src);
          return (
            <StatTile key={src} label={t(src === "chesscom" ? "chess.com rating" : "lichess rating")}
                  value={p ? String(p.rating) : "—"}
                  Icon={src === "chesscom" ? Trophy : Crown}
                  color={src === "chesscom" ? "var(--chart-2)" : "var(--chart-3)"}
                  sub={p ? t("{tc} · {n} games", { tc: p.time_class, n: p.games }) : undefined} />
          );
        })}
        <StatTile label={t("accuracy")} Icon={Target} color="var(--chart-4)" value={ov
              ? (((ov.accuracy.white ?? 0) + (ov.accuracy.black ?? 0)) / 2).toFixed(1) : "—"}
              sub={ov ? t("white {w} · black {b}", { w: ov.accuracy.white, b: ov.accuracy.black }) : undefined} />
        <StatTile label={t("accuracy (lichess formula)")} Icon={Gauge} color="var(--chart-5)" value={ov?.lichess_accuracy
              ? (((ov.lichess_accuracy.white ?? 0) + (ov.lichess_accuracy.black ?? 0)) / 2).toFixed(1) : "—"}
              sub={ov?.lichess_accuracy ? t("white {w} · black {b}", { w: ov.lichess_accuracy.white, b: ov.lichess_accuracy.black }) : t("not computed")} />
        <StatTile label={t("errors / game")} Icon={AlertTriangle} color="var(--chart-1)" value={ov ? String(ov.big_errors_per_game) : "—"} />
        <StatTile label={t("best move %")} Icon={Sparkles} color="var(--chart-2)" value={ov ? `${(100 * ((ov.label_counts.best ?? 0) + (ov.label_counts.brilliant ?? 0)) / Object.values(ov.label_counts).reduce((a, b) => a + b, 0)).toFixed(1)}%` : "—"} />
      </div>

      <How storeKey="chessstats.how.head">
        <Def term={t("the whole page follows these filters")}>{t("speed + window narrow every card below; the window counts your last N months of games, not calendar months.")}</Def>
        <Def term={t("accuracy / accuracy (lichess formula)")}>{t("your average game — White and Black counted equally — computed locally from the engine pass; open any game and its \"how to read this\" for the exact formula.")}</Def>
        <Def term={t("best move %")}>{t("share of all your moves where you played Stockfish's top choice.")}</Def>
        <Def term={t("errors / game")}>{t("big errors only (inaccuracies excluded), per game.")}</Def>
        <Def term={t("chess.com rating / lichess rating")}>{t("the rating each platform publishes for you today — the time class you play most there, fetched live and cached 6 h.")}</Def>
      </How>

      {(tc !== "rapid" || months !== 0 || eloCl !== "rapid"
        || JSON.stringify(axesOn) !== JSON.stringify(AXES_ON_DEFAULT)) && (
        <div className="flex justify-end -mt-1">
          <Button size="sm" variant="ghost" className="h-7 text-xs px-2"
                  title={t("reset time class, window, elo class and skill axes to their defaults")}
                  onClick={() => { setTc("rapid"); setMonths(0); setEloCl("rapid"); setAxesOn(AXES_ON_DEFAULT); }}>
            {t("✕ reset view")}
          </Button>
        </div>
      )}

      {prog && <ProgressCard prog={prog} />}

      {/* our own real-elo estimate: rated games, rolling last 3 months */}
      <Card>
        <CardHeader className="flex-row flex-wrap items-center justify-between gap-2 py-3">
          <CardTitle className="text-base">{t("real elo — {cl}, last 3 months", { cl: t(eloCl) })}</CardTitle>
          <div className="flex items-center gap-3 flex-wrap">
            <Segmented value={eloCl} onChange={setEloCl}
                       options={(["rapid", "blitz", "bullet", "all"] as const).map((c) => ({
                         v: c, label: t(c), icon: <TimeClassIcon timeClass={c} size={12} />,
                       }))} />
            <span className="text-xs text-muted-foreground">{t("rolling window")}</span>
          </div>
        </CardHeader>
        <CardContent className="flex flex-wrap items-end gap-x-8 gap-y-3">
          {(() => {
            const e = elo3m ? elo3m.estimates.all : null;
            if (!elo3m || !e || e.ml_elo == null)
              return <p className="text-sm text-muted-foreground">{t("no rated {cl} games in this window", { cl: t(eloCl) })}</p>;
            const pts = elo3m.points;
            const withOpp = pts.filter((p) => p.opp_rating != null);
            const wins = withOpp.filter((p) => p.result === "win").length;
            const draws = withOpp.filter((p) => p.result === "draw").length;
            const oppAvg = withOpp.reduce((a, p) => a + p.opp_rating!, 0) / (withOpp.length || 1);
            const posted = pts[pts.length - 1]?.my_rating;
            const peak = elo3m.peaks?.[eloCl] ?? elo3m.peaks?.all;
            return (
              <>
                <UiTooltip>
                  <TooltipTrigger asChild>
                    <div className="flex flex-col cursor-help">
                      <span className="text-4xl font-semibold" style={{ color: "var(--primary)" }}>{Math.round(e.ml_elo)}</span>
                      <span className="text-xs text-muted-foreground">
                        {e.ci95 ? t("best estimate · probably between {lo} and {hi}", { lo: e.ci95[0], hi: e.ci95[1] }) : t("best estimate")}
                      </span>
                    </div>
                  </TooltipTrigger>
                  <TooltipContent>
                    {t("Our own rating for you, computed from who you faced and what you scored — chess.com's number is not an input. It answers: \"what rating would let you expect to score exactly the {pct}% you actually scored against these opponents?\" The 95% interval is how precise that answer is — wide means few games.", { pct: e.score_pct })}
                  </TooltipContent>
                </UiTooltip>
                <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
                  <Term label={t("elo replay")} value={e.final_running_elo ?? "—"}
                        tip={t("We re-played your last 3 months game by game with a standard Elo calculator (K=20: each game moves the number up to ~20 points). It tracks how the results would have moved a rating starting from your first posted rating.")} />
                  <Term label={t("performance")} value={Math.round(oppAvg + 400 * (e.score_pct / 100 - 0.5))}
                        tip={t("A classic chess 'performance rating': average opponent rating, shifted by how well you scored against them. Score 50% → it equals the opponent average; +10% adds ~40 points.")} />
                  <Term label={t("chess.com now")} value={posted ?? "—"}
                        tip={t("The rating chess.com itself shows for you today (from your most recent ingested game).")} />
                  <Term label={t("peak")} value={peak ? `${peak.rating} · ${new Date(peak.start_utc).toLocaleDateString(locale, { month: "short", day: "numeric", year: "numeric" })}` : "—"}
                        tip={t("Your all-time highest chess.com {cl}rating seen in your imported games. Not windowed — your whole history counts, even outside these 3 months.", { cl: eloCl === "all" ? "" : `${t(eloCl)} ` })} />
                  <Term label={t("last 3 months")} value={t("{n} games · {w}W {d}D {l}L vs avg {avg}", { n: e.n, w: wins, d: draws, l: e.n - wins - draws, avg: Math.round(oppAvg) })}
                        tip={t("Every rated game of this type from the last 3 months (a rolling window — it re-computes each time you open the dashboard), the average rating of the opponents you faced.")} />
                </div>
              </>
            );
          })()}
        </CardContent>
        {elo3m?.peaks && Object.keys(elo3m.peaks).length > 0 && (
          <CardContent className="pt-0 flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted-foreground">
            <span className="uppercase tracking-wide">{t("all-time peaks by game type:")}</span>
            {Object.entries(elo3m.peaks)
              .filter(([cl]) => cl !== "all")
              .sort((a, b) => b[1].rating - a[1].rating)
              .map(([cl, p]) => (
                <span key={cl}>
                  {t(cl)} <span className="font-medium text-foreground">{p.rating}</span>
                  {" · "}{new Date(p.start_utc).toLocaleDateString(locale, { month: "short", day: "numeric", year: "numeric" })}
                </span>
              ))}
          </CardContent>
        )}
      </Card>

      {/* rating: posted vs our own Elo model */}
      <Card>
        <CardHeader className="flex-row flex-wrap items-center justify-between gap-2 py-3">
          <div className="flex items-center gap-3">
            <CardTitle className="text-base">{t("rating — posted vs our Elo model")}</CardTitle>
            {rating && (() => {
              const cl = tc === "all" ? "all" : tc;
              const e = rating.estimates[cl] ?? rating.estimates.all;
              const fit = rating.accuracy_fit;
              return (
                <span className="text-xs text-muted-foreground">
                  ML {e?.ml_elo ?? "—"}{e?.ci95 ? ` (${e.ci95[0]}–${e.ci95[1]})` : ""}
                  {fit.implied_elo ? ` · ${t("accuracy-implied")} ${fit.implied_elo}` : ""}
                </span>
              );
            })()}
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <Segmented label={t("window")} value={String(months)}
                       onChange={(v) => setMonths(Number(v))} options={windowOpts(t)} />
            <Segmented value={tc} onChange={setTc} options={speedOpts(t)} />
          </div>
        </CardHeader>
        <CardContent className="h-56 sm:h-64">
          {!rating ? (
            <div className="flex h-full items-center justify-center">
              <div className="animate-pulse space-y-2 w-full">
                <div className="h-4 bg-muted rounded w-3/4"></div>
                <div className="h-32 bg-muted rounded"></div>
                <div className="h-4 bg-muted rounded w-1/2"></div>
              </div>
            </div>
          ) : rating.points.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("no games in window")}</p>
          ) : (
            <ResponsiveContainer width="100%" height="100%">
              {(() => {
                const e = rating.estimates[tc === "all" ? "all" : tc] ?? rating.estimates.all;
                const ci = e?.ci95 ?? null;
                const ml = e?.ml_elo ?? null;
                const band = ci != null && ml != null;
                const ys = rating.points.flatMap(p => [p.my_rating, p.running_elo, p.opp_rating]).filter((v): v is number => v != null);
                if (ci) ys.push(ci[0], ci[1]);
                const yLo = Math.floor(Math.min(...ys) / 25) * 25 - 25;
                const yHi = Math.ceil(Math.max(...ys) / 25) * 25 + 25;
                return (
                  <LineChart data={rating.points} margin={{ top: 5, right: 10, bottom: 0, left: -15 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
                    <XAxis dataKey="start_utc" scale="time" type="number" domain={["dataMin", "dataMax"]}
                           minTickGap={28}
                           tickFormatter={(ms: number) => new Date(ms).toLocaleDateString(locale, { month: "short", year: "2-digit" })}
                           tick={{ fontSize: 11, fill: "var(--muted-foreground)" }} />
                    <YAxis domain={[yLo, yHi]} tick={{ fontSize: 11, fill: "var(--muted-foreground)" }} />
                    {band && <>
                      <ReferenceArea y1={ci[0]} y2={ci[1]}
                                     fill="var(--primary)" fillOpacity={0.08} stroke="none" />
                      <ReferenceLine y={ci[0]} stroke="var(--primary)" strokeDasharray="2 4" strokeOpacity={0.5} />
                      <ReferenceLine y={ci[1]} stroke="var(--primary)" strokeDasharray="2 4" strokeOpacity={0.5} />
                      <ReferenceLine y={ml} stroke="var(--primary)" strokeWidth={1.5} strokeDasharray="6 4"
                                     label={{ value: `ML ${ml}`, position: "insideTopRight", fontSize: 11, fill: "var(--primary)" }} />
                    </>}
                    <Tooltip contentStyle={{ background: "var(--card)", border: "1px solid var(--border)", borderRadius: 8 }}
                             labelStyle={{ color: "var(--foreground)" }}
                             labelFormatter={(ms) => formatDate(Number(ms))} />
                    <Line type="monotone" dataKey="my_rating" name="chess.com" stroke="var(--muted-foreground)" strokeWidth={1.5} dot={false} connectNulls />
                    <Line type="monotone" dataKey="running_elo" name={t("our Elo")} stroke="var(--primary)" strokeWidth={2} dot={false} connectNulls />
                  </LineChart>
                );
              })()}
            </ResponsiveContainer>
          )}
        </CardContent>
        <CardContent className="pt-0">
          <How storeKey="chessstats.how.rating">
            <Def term={t("grey line")}>{t("the rating chess.com posted after each of your games.")}</Def>
            <Def term={t("coloured line")}>{t("our Elo replay: starting from your first posted rating, every game is re-scored (K=20) against the opponent ratings from the same games. It should hug the posted line — where they split, the site adjusted something outside your games, or a game was rated oddly.")}</Def>
            <Def term={t("dashed band")}>{t("the range your true strength probably sits in given only these games; it narrows as you play more.")}</Def>
            <Def term={t("accuracy-implied")}>{t("the rating your accuracy level typically corresponds to at this field of opponents — fitted over their rated games on your main platform, not just the window; shown only when accuracy actually tracks rating.")}</Def>
          </How>
        </CardContent>
      </Card>

      {/* accuracy: chess.com posted vs our formula */}
      <Card>
        <CardHeader className="flex-row flex-wrap items-center justify-between gap-2 py-3">
          <div className="flex items-center gap-3">
            <CardTitle className="text-base">{t("accuracy — chess.com posted vs our accuracy")}</CardTitle>
            {postedAcc.gap != null && (
              <span className="text-xs text-muted-foreground">
                {t("posted − ours")} {postedAcc.gap > 0 ? "+" : ""}{postedAcc.gap} pts
                {" · "}{t("{n} games", { n: postedAcc.nPosted })}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <Segmented label={t("window")} value={String(months)}
                       onChange={(v) => setMonths(Number(v))} options={windowOpts(t)} />
            <Segmented value={tc} onChange={setTc} options={speedOpts(t)} />
          </div>
        </CardHeader>
        <CardContent className="h-56 sm:h-64">
          {postedAcc.series.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("no games in window")}</p>
          ) : (
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={postedAcc.series} margin={{ top: 5, right: 10, bottom: 0, left: -15 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
                <XAxis dataKey="start_utc" scale="time" type="number" domain={["dataMin", "dataMax"]}
                       minTickGap={28}
                       tickFormatter={(ms: number) => new Date(ms).toLocaleDateString(locale, { month: "short", year: "2-digit" })}
                       tick={{ fontSize: 11, fill: "var(--muted-foreground)" }} />
                <YAxis domain={[0, 100]} tick={{ fontSize: 11, fill: "var(--muted-foreground)" }} />
                <Tooltip contentStyle={{ background: "var(--card)", border: "1px solid var(--border)", borderRadius: 8 }}
                         labelStyle={{ color: "var(--foreground)" }}
                         labelFormatter={(ms) => formatDate(Number(ms))} />
                <Line type="linear" dataKey="posted" name="chess.com" stroke="var(--muted-foreground)" strokeWidth={1} dot={{ r: 2 }} connectNulls />
                <Line type="linear" dataKey="accuracy" name={t("our accuracy")} stroke="var(--primary)" strokeWidth={1.5} dot={{ r: 2 }} connectNulls />
              </LineChart>
            </ResponsiveContainer>
          )}
        </CardContent>
        <CardContent className="pt-0">
          <How storeKey="chessstats.how.accposted">
            <Def term={t("grey line")}>{t("one dot per game where chess.com published its accuracy — grey = chess.com's posted number, coloured = our chess.com-style formula recomputed on that same game.")}</Def>
            <Def term={t("coloured line")}>{t("our chess.com-style formula recomputed on the same games from the engine pass — it should hug the posted line; the gap is computed on the matched games only.")}</Def>
            <Def term="lichess">{t("only chess.com publishes a per-game accuracy; lichess' API gives none, so its games have no grey line (our lichess-style formula is computed locally below).")}</Def>
          </How>
        </CardContent>
      </Card>

      {/* skill profile: radar of your average game (0 = your worst game on
          that axis, 100 = your best) + monthly trend of each weakness */}
      {axes && axes.axes.length > 0 && (() => {
        const radar = axes.axes.map((a) => {
          const spread = Math.abs(a.worst - a.best);
          const score = spread < 1e-9 ? 100
            : (a.higher_better
                ? (100 * (a.avg - a.worst) / spread)
                : (100 * (a.worst - a.avg) / spread));
          return { axis: t(a.name), score: Math.round(score),
                   avg: a.avg, best: a.best, hint: t(a.hint) };
        });
        return (
          <div className="grid lg:grid-cols-5 gap-4">
            <Card className="lg:col-span-2">
              <CardHeader className="py-3">
                <CardTitle className="text-base">{t("skill profile — {n} games", { n: axes.games })}</CardTitle>
                <p className="text-xs text-muted-foreground">
                  {t("your average game, each axis rescaled between your own worst (0) and best (100) game; games with fewer than 8 of your moves are ignored")}
                </p>
              </CardHeader>
              <CardContent className="h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <RadarChart data={radar} outerRadius="70%">
                    <PolarGrid stroke="var(--border)" />
                    <PolarAngleAxis dataKey="axis" tick={{ fontSize: 11, fill: "var(--muted-foreground)" }} />
                    <PolarRadiusAxis domain={[0, 100]} tickCount={3} angle={90}
                                     tick={{ fontSize: 9, fill: "var(--muted-foreground)" }} />
                    <Radar dataKey="score" stroke="var(--primary)" fill="var(--primary)" fillOpacity={0.35} />
                    <Tooltip contentStyle={{ background: "var(--card)", border: "1px solid var(--border)", borderRadius: 8 }}
                             labelStyle={{ color: "var(--foreground)" }}
                             formatter={(v, _n, p) => [t("{v}/100 · avg {avg} · best {best}", { v: Number(v), avg: p.payload.avg, best: p.payload.best }), ""]}
                             />
                  </RadarChart>
                </ResponsiveContainer>
              </CardContent>
              <CardContent className="pt-0">
                <How storeKey="chessstats.how.radar">
                  <Def term={t("each axis")}>{t("one measurable habit (hover the chips on the right card for exact definitions): how often you blunder, how often the engine's best move was one ply away and you still missed it, how well you convert winning positions, etc.")}</Def>
                  <Def term={t("the scale")}>{t("0–100 between your OWN games, not other players: 0 is your worst game in the window on that axis, 100 your best. A flat spot is your weakest habit; the raw averages sit in the tooltip.")}</Def>
                </How>
              </CardContent>
            </Card>
            <Card className="lg:col-span-3">
              <CardHeader className="flex-row flex-wrap items-center justify-between gap-2 py-3">
                <CardTitle className="text-base">{t("is it improving? monthly averages per skill")}</CardTitle>
                <ToggleSet values={axesOn} onChange={setAxesOn}
                           options={axes.axes.filter((a) => !a.higher_better)
                             .map((a) => ({ v: a.key, label: t(a.name), title: t(a.hint) }))} />
              </CardHeader>
              <CardContent className="h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={axes.history} margin={{ top: 5, right: 10, bottom: 0, left: -15 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
                    <XAxis dataKey="month" tickFormatter={(m: string) => monthLabel(m, locale)}
                           tick={{ fontSize: 11, fill: "var(--muted-foreground)" }} />
                    <YAxis tick={{ fontSize: 11, fill: "var(--muted-foreground)" }}
                           tickFormatter={(v) => `${v}/100`} />
                    <Tooltip contentStyle={{ background: "var(--card)", border: "1px solid var(--border)", borderRadius: 8 }}
                             labelStyle={{ color: "var(--foreground)" }}
                             labelFormatter={(m) => t("{m} · {n} games", { m: monthLabel(String(m), locale), n: axes.history.find(h => h.month === m)?.games ?? 0 })} />
                    {axes.axes.filter((a) => axesOn.includes(a.key)).map((a, i) => (
                      <Line key={a.key} type="monotone" dataKey={a.key} name={t(a.name)}
                            stroke={SER[i % SER.length]} strokeWidth={2} dot={{ r: 2 }}
                            connectNulls strokeDasharray={a.higher_better ? "4 3" : undefined} />
                    ))}
                  </LineChart>
                </ResponsiveContainer>
              </CardContent>
              <CardContent className="pt-0 text-xs text-muted-foreground">
                {t("lower = better for these; a line bending down = the weakness is shrinking")}
              </CardContent>
            </Card>
          </div>
        );
      })()}

      {/* the hall of shame: costliest moves in the window, click to drill */}
      <Card>
        <CardHeader className="flex-row flex-wrap items-center justify-between gap-2 py-3">
          <CardTitle className="text-base">{t("turning points — your costliest moves")}</CardTitle>
          <div className="flex items-center gap-2 flex-wrap">
            <Segmented label={t("window")} value={String(months)}
                       onChange={(v) => setMonths(Number(v))} options={windowOpts(t)} />
            <Segmented value={tc} onChange={setTc} options={speedOpts(t)} />
          </div>
        </CardHeader>
        <CardContent>
          {tp.length === 0
            ? <p className="text-sm text-muted-foreground">{t("no errors in window")}</p> : (
            <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-4 gap-2">
              {tp.map((p) => (
                <button key={`${p.game_id}-${p.ply}`} onClick={() => onOpen(p.game_id)}
                        className="group text-left rounded-xl border bg-card px-3 py-2.5 flex flex-col gap-1.5
                                   transition-[transform,box-shadow,border-color] duration-150
                                   hover:-translate-y-0.5 hover:shadow-lg hover:shadow-black/5 hover:border-primary/40">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold"
                          style={{ color: KIND_COLOR[p.kind] }}>
                      <span className="w-2 h-2 rounded-full inline-block"
                            style={{ background: KIND_COLOR[p.kind] }} />
                      {p.kind === "missed_win" ? t("missed win") : t(p.kind)}
                    </span>
                    <span className="text-[11px] text-muted-foreground tabular-nums">
                      {new Date(p.start_utc).toLocaleDateString(locale, { month: "short", day: "numeric" })}
                    </span>
                  </div>
                  <div className="text-sm">
                    <span className="text-muted-foreground">{p.move_no}.</span>
                    <span className="font-semibold">{p.san}</span>
                    <span className="text-xs text-muted-foreground"> — {p.wc_before * 100 | 0}% → {p.wc_after * 100 | 0}%</span>
                  </div>
                  <div className="h-1.5 rounded-full bg-muted overflow-hidden flex">
                    <span className="block h-full" style={{
                      width: `${Math.max(2, p.wc_after * 100)}%`,
                      background: KIND_COLOR[p.kind],
                    }} />
                  </div>
                  <div className="text-xs text-muted-foreground truncate">
                    {p.eco ? `${p.eco} ${p.opening}` : `${t(p.time_class)} · ${t("−{p}% win chance", { p: p.wc_loss_pct })}`}
                  </div>
                </button>
              ))}
            </div>
          )}
        </CardContent>
        <CardContent className="pt-0 text-xs text-muted-foreground">
          {t("every blunder/mistake plus quiet moves that gave up a winning position (\"missed win\") — sorted by win chance lost; click a card to open the coach view of that game")}
        </CardContent>
      </Card>

      {/* accuracy by platform */}
      <Card>
        <CardHeader className="py-3">
          <CardTitle className="text-base">{t("accuracy by platform")}</CardTitle>
        </CardHeader>
        <CardContent className="h-64">
          {platMonthly.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("no games in window")}</p>
          ) : (
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={platMonthly} margin={{ top: 5, right: 10, bottom: 0, left: -15 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
                <XAxis dataKey="month" tick={{ fontSize: 11, fill: "var(--muted-foreground)" }} />
                <YAxis domain={[0, 100]} tick={{ fontSize: 11, fill: "var(--muted-foreground)" }} />
                <Tooltip contentStyle={{ background: "var(--card)", border: "1px solid var(--border)", borderRadius: 8 }}
                         labelStyle={{ color: "var(--foreground)" }} />
                <Line type="monotone" dataKey="chesscom" name="chess.com" stroke="var(--primary)" strokeWidth={2} dot={{ r: 3 }} connectNulls />
                <Line type="monotone" dataKey="lichess" name="lichess" stroke="var(--c2, #22c55e)" strokeWidth={2} dot={{ r: 3 }} connectNulls />
              </LineChart>
            </ResponsiveContainer>
          )}
        </CardContent>
        <CardContent className="pt-0">
          <How storeKey="chessstats.how.platacc">
            <Def term={t("one point per month")}>{t("the mean accuracy of your games that month, split by the site they were played on — same formula on both sides, so a gap reflects how you play there (pool, format, habits), not the scorer.")}</Def>
            <Def term={t("few games")}>{t("a platform line with 1–2 games that month swings hard; hover a point to read the values.")}</Def>
          </How>
        </CardContent>
      </Card>

      {/* accuracy over time */}
      <Card>
        <CardHeader className="flex-row flex-wrap items-center justify-between gap-2 py-3">
          <CardTitle className="text-base">{t("accuracy over time")}</CardTitle>
          <div className="flex items-center gap-2 flex-wrap">
            <Segmented label={t("window")} value={String(months)}
                       onChange={(v) => setMonths(Number(v))} options={windowOpts(t)} />
            <Segmented value={tc} onChange={setTc} options={speedOpts(t)} />
          </div>
        </CardHeader>
        <CardContent className="h-64">
          {monthly.length === 0 ? <p className="text-sm text-muted-foreground">{t("no games in window")}</p> : (
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={monthly} margin={{ top: 5, right: 10, bottom: 0, left: -15 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
                <XAxis dataKey="month" tick={{ fontSize: 11, fill: "var(--muted-foreground)" }} />
                <YAxis domain={[0, 100]} tick={{ fontSize: 11, fill: "var(--muted-foreground)" }} />
                <Tooltip contentStyle={{ background: "var(--card)", border: "1px solid var(--border)", borderRadius: 8 }}
                         labelStyle={{ color: "var(--foreground)" }} />
                <Line type="monotone" dataKey="accuracy" name={t("accuracy")} stroke="var(--primary)" strokeWidth={2} dot={{ r: 3 }} />
                <Line type="monotone" dataKey="lichess_accuracy" name={t("accuracy (lichess formula)")} stroke="var(--c2, #22c55e)" strokeWidth={2} dot={{ r: 3 }} connectNulls />
              </LineChart>
            </ResponsiveContainer>
          )}
        </CardContent>
        <CardContent className="pt-0">
          <How storeKey="chessstats.how.acctime">
            <Def term={t("one point per month")}>{t("the mean accuracy of the games you played that month — a quiet month still gets its point; months with few games bounce more.")}</Def>
            <Def term={t("two lines")}>{t("same games, two scoring formulas (chess.com-style vs lichess-style); they move together — a trend you see in both is real.")}</Def>
          </How>
        </CardContent>
      </Card>

      {/* repertoire */}
      <Card>
        <CardHeader className="py-3"><CardTitle className="text-base">{t("repertoire (as played)")}</CardTitle></CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>eco</TableHead><TableHead>{t("opening")}</TableHead>
                <TableHead className="text-right">{t("games")}</TableHead>
                <TableHead className="text-right">{t("score")}</TableHead>
                <TableHead className="text-right" title={t("chess.com-style accuracy")}>{t("acc")}</TableHead>
                <TableHead className="text-right" title={t("lichess-formula accuracy — the lila formula recomputed locally from our engine evaluations, not a number published by lichess")}>{t("lichess formula")}</TableHead>
                <TableHead className="text-right">{t("err/game")}</TableHead>
                <TableHead className="text-right">{t("leaves book")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rep.map((r) => (
                <TableRow key={`${r.eco}-${r.name}`}>
                  <td className="font-mono text-xs">{r.eco}</td>
                  <td className="max-w-72 truncate">{r.name}</td>
                  <td className="text-right">{r.games}<span className="text-muted-foreground text-xs"> ({t("{w}W/{b}B", { w: r.as_white, b: r.as_black })})</span></td>
                  <td className="text-right" style={{ color: r.score_pct >= 55 ? "var(--success)" : r.score_pct < 45 ? "var(--error)" : undefined }}>
                    {r.score_pct}%</td>
                  <td className="text-right">{r.accuracy}</td>
                  <td className="text-right">{r.lichess_accuracy ?? "—"}</td>
                  <td className="text-right">{r.errors_per_game}</td>
                  <td className="text-right text-muted-foreground">
                    {r.avg_deviation_ply == null ? t("in book") : t("ply {n}", { n: Math.ceil(r.avg_deviation_ply) })}</td>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <p className="sm:hidden mt-1 text-[11px] text-muted-foreground">{t("↔ swipe the table sideways for the rest of the columns")}</p>
          <div className="mt-2">
            <How storeKey="chessstats.how.rep">
              <Def term={t("one row per opening")}>{t("games you actually reached it in, as White and Black split; score = points per game (win 100 / draw 50).")}</Def>
              <Def term={t("acc · lichess")}>{t("your average accuracy in just this line, on each scale.")}</Def>
              <Def term={t("err/game")}>{t("blunders+mistakes per game here — compare across rows to find the openings where you actually lose points.")}</Def>
              <Def term={t("leaves book")}>{t("the move number where your games usually stop following the named theory line — \"in book\" means you never left it inside the book's depth. Where you leave theory is where your real repertoire starts.")}</Def>
            </How>
          </div>
        </CardContent>
      </Card>

      {/* where you first go wrong per opening line */}
      {ocoach && ocoach.lines.length > 0 && (
        <Card>
          <CardHeader className="py-3">
            <CardTitle className="text-base">{t("opening coach — first thing you get wrong")}</CardTitle>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>eco</TableHead><TableHead>{t("opening")}</TableHead>
                  <TableHead className="text-right">{t("games")}</TableHead>
                  <TableHead className="text-right">{t("go wrong")}</TableHead>
                  <TableHead className="text-center" title={t("the move you repeat getting wrong here")}>{t("repeat error")}</TableHead>
                  <TableHead className="text-right">{t("avg loss")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {ocoach.lines.map((l) => (
                  <TableRow key={`${l.eco}-${l.name}`}>
                    <td className="font-mono text-xs">{l.eco}</td>
                    <td className="max-w-64 truncate">
                      {onOpenOpening ? (
                        <button type="button"
                                onClick={() => onOpenOpening(l.eco, l.name)}
                                title={t("open the opening documentation")}
                                className="max-w-full truncate text-left underline decoration-dotted underline-offset-2 hover:text-primary">
                          {l.name}
                        </button>
                      ) : l.name}
                    </td>
                    <td className="text-right">{l.games}</td>
                    <td className="text-right" style={{ color: l.wrong_pct >= 50 ? "var(--error)" : undefined }}>
                      {l.wrong_pct}%
                    </td>
                    <td className="text-center">
                      {l.repeat ? (
                        <button type="button"
                                onClick={() => { endRepeatHover(); setRepeatPeek(l.repeat); }}
                                onPointerEnter={(e) => {
                                  if (e.pointerType === "mouse") hoverRepeat(l.repeat!, e.currentTarget);
                                }}
                                onPointerLeave={endRepeatHover}
                                title={t("move {n}: you played {san} {c}× ({from}→{to})", { n: Math.floor(l.repeat.ply / 2) + 1, san: l.repeat.san, c: l.repeat.count, from: l.repeat.from_sq, to: l.repeat.to_sq })}
                                className="inline-flex flex-col items-center rounded-md px-1.5 py-0.5 font-mono text-xs leading-tight hover:bg-muted/60">
                          <span>
                            {l.repeat.san} <span className="text-muted-foreground">×{l.repeat.count}</span>
                          </span>
                          {l.repeat.best_san && (
                            <span style={{ color: "var(--success)" }}>
                              → {l.repeat.best_san}
                            </span>
                          )}
                        </button>
                      ) : "—"}
                    </td>
                    <td className="text-right">
                      {l.repeat ? `${(l.repeat.avg_wc_loss * 100).toFixed(0)}%` : "—"}
                    </td>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <p className="sm:hidden mt-1 text-[11px] text-muted-foreground">{t("↔ swipe the table sideways for the rest of the columns")}</p>
            <div className="mt-2">
              <How storeKey="chessstats.how.ocoach">
                <Def term={t("go wrong")}>{t("share of your games in this line where you committed at least one blunder or mistake (inaccuracies don't count as going wrong).")}</Def>
                <Def term={t("repeat error · ×n")}>{t("the exact move you keep playing wrong here, and how many games you've now played it wrong — a repeated one-move mistake is pure memory, not tactics: fix it once.")}</Def>
                <Def term={t("instead")}>{t("what the engine wants in that spot; avg loss = how much win chance the wrong move costs on average.")}</Def>
                <Def term={t("the board")}>{t("hover the move to see the position before it (the move you played in its label colour, the engine's better move as the green arrow). Click for the full board, how you got there and the engine line.")}</Def>
              </How>
            </div>
            <p className="text-xs text-muted-foreground mt-2">
              {t("lines with ≥{n} games, ranked by how often you repeat the same first error.", { n: ocoach.min_games })}
            </p>
          </CardContent>
        </Card>
      )}

      {/* personal opening book: what you actually play, engine-corrected */}
      {book && book.lines.length > 0 && (
        <Card>
          <CardHeader className="py-3">
            <CardTitle className="text-base">
              {t("opening book — what I actually play (first {n} moves)", { n: Math.floor(book.horizon_ply / 2) })}
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-2">
            {book.lines.slice(0, 6).map((l) => (
              <div key={`${l.eco}:${l.color}:${l.name}`} className="flex flex-col gap-1">
                <div className="flex items-center gap-2 text-xs">
                  <span className="font-mono">{l.eco}</span>
                  <span className="font-medium">{l.name}</span>
                  <span className="text-muted-foreground">({t(l.color)})</span>
                  <span className="text-muted-foreground">{t("{n} games", { n: l.games })}</span>
                  {l.fixes > 0 && (
                    <span className="rounded bg-amber-500/20 px-1 text-amber-500"
                          title={t("a move you almost always play here is a blunder/mistake — the book plays the engine's move instead")}>
                      {t("{n} fix", { n: l.fixes })}
                    </span>
                  )}
                  <span className="ml-auto font-mono"
                        title={t("share of your games in this line that followed the book moves")}>
                    {l.compliance_pct}%
                  </span>
                </div>
                <div className="flex flex-wrap gap-1 items-center">
                  {l.moves.map((m) => (
                    <span key={m.ply}
                          className={
                            m.kind === "fix"
                              ? "rounded bg-amber-500/20 text-amber-500 px-1 font-mono text-[11px]"
                              : "rounded border border-border px-1 font-mono text-[11px]"
                          }
                          title={m.kind === "fix"
                            ? t("across ALL your openings you play {san} here in {all_of} games and {all_err} of them are mistakes — instead: {rec_san}{extra}", {
                                san: m.san, all_of: m.all_of, all_err: m.all_err, rec_san: m.rec_san,
                                extra: m.of > m.all_of ? t(" (in this line: {p}/{of})", { p: m.played, of: m.of }) : "",
                              })
                            : t("you play {san} in {follows}/{of} of these games", { san: m.san, follows: m.follows, of: m.of })}>
                      {m.ply}.{m.kind === "fix" ? `${m.san}→${m.rec_san}` : m.san}
                    </span>
                  ))}
                  <span className="flex-1 h-1.5 rounded bg-border overflow-hidden"
                        title={t("book compliance {p}%", { p: l.compliance_pct ?? 0 })}>
                    <span className="block h-full"
                          style={{ width: `${l.compliance_pct ?? 0}%`,
                                   background: "var(--success)" }} />
                  </span>
                </div>
              </div>
            ))}
            <p className="text-xs text-muted-foreground mt-2">
              {t("your modal move per position across ≥{n}-game lines;", { n: book.min_games })}{" "}
              <span className="text-amber-500">{t("amber")}</span>{t(" = a position you reached at least twice (counted across all your openings), where your usual move there is a mistake or blunder over half the time — the arrow shows the engine's move instead. Lines with a fix first, then worst compliance.")}
            </p>
          </CardContent>
        </Card>
      )}

      {/* tilt + rating leakage: what one error costs, where points leak */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {tilt && tilt.after_error_rate != null && (
          <Card>
            <CardHeader className="py-3">
              <CardTitle className="text-base">{t("error cascades — my errors cluster")}</CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-2">
              <div className="flex items-baseline gap-3">
                <span className="text-3xl font-semibold" style={{ color: "var(--error)" }}>
                  {tilt.after_error_rate}%
                </span>
                <span className="text-sm text-muted-foreground">
                  {t("of your errors are followed by another of your errors within the next 2 moves — vs {p}% after a clean move", { p: tilt.after_clean_rate ?? "—" })}
                </span>
              </div>
              <p className="text-xs text-muted-foreground">
                {t("×{r} clustering right after a mistake or blunder. Mixed signal: partly tilt, partly the position genuinely getting sharper after a blunder — but the next move after an error is where to be most careful. ({em} error moves, {cm} clean moves in this window)", { r: tilt.ratio ?? "—", em: tilt.error_moves, cm: tilt.clean_moves })}
              </p>
            </CardContent>
          </Card>
        )}
        {leak && leak.bands.length > 0 && (
          <Card>
            <CardHeader className="py-3">
              <CardTitle className="text-base">{t("rating leakage — score vs expectation")}</CardTitle>
            </CardHeader>
            <CardContent>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t("opponent")}</TableHead>
                    <TableHead className="text-right">{t("games")}</TableHead>
                    <TableHead className="text-right">{t("score")}</TableHead>
                    <TableHead className="text-right">{t("expected")}</TableHead>
                    <TableHead className="text-right">±</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {leak.bands.map((b) => (
                    <TableRow key={b.band}>
                      <td className="text-xs">{t(b.band)}</td>
                      <td className="text-right">{b.games}</td>
                      <td className="text-right">{b.score_pct}%</td>
                      <td className="text-right text-muted-foreground">{b.expected_pct}%</td>
                      <td className="text-right"
                          style={{ color: b.delta < -3 ? "var(--error)" : b.delta > 3 ? "var(--success)" : undefined }}>
                        {b.delta > 0 ? "+" : ""}{b.delta}
                      </td>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              <p className="text-xs text-muted-foreground mt-2">
                {t("standard Elo expectation from the rating gap (K-free: pure pre-game odds). A big negative on \"vs weaker\" = points leaking to games you should convert. ({n} rated games)", { n: leak.rated_games })}
              </p>
            </CardContent>
          </Card>
        )}
      </div>

      {/* errors across game progression */}
      <Card>
        <CardHeader className="py-3"><CardTitle className="text-base">{t("avg win-chance loss across the game (move 1 → end)")}</CardTitle></CardHeader>
        <CardContent className="h-48">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={stage} margin={{ top: 5, right: 10, bottom: 0, left: -15 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
              <XAxis dataKey="name" minTickGap={24} tick={{ fontSize: 11, fill: "var(--muted-foreground)" }} />
              <YAxis tick={{ fontSize: 11, fill: "var(--muted-foreground)" }} />
              <Tooltip contentStyle={{ background: "var(--card)", border: "1px solid var(--border)", borderRadius: 8 }}
                       labelStyle={{ color: "var(--foreground)" }} />
              <Line type="monotone" dataKey="avg_wc_loss" name={t("avg win-chance loss")} stroke="var(--error)" strokeWidth={2} dot={{ r: 2 }} />
            </LineChart>
          </ResponsiveContainer>
        </CardContent>
        <CardContent className="pt-0">
          <How storeKey="chessstats.how.stage">
            <Def term={t("the line")}>{t("averaged over all your games in the window: how much win chance you give up per move in each 10-move stretch. Move numbers, not phases — every game is stretched onto the same axis, so short games only reach the left part.")}</Def>
            <Def term={t("reading it")}>{t("a hump late in the line = the tiredness/endgame pattern; a spike at move 1–8 is an opening-memory hole. Flat and low = the damage isn't concentrated anywhere.")}</Def>
          </How>
        </CardContent>
      </Card>

      <div className="grid md:grid-cols-2 gap-4">
        {/* error taxonomy */}
        <Card>
          <CardHeader className="py-3"><CardTitle className="text-base">{t("move quality distribution")}</CardTitle></CardHeader>
          <CardContent className="h-56">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={taxonomy} layout="vertical" margin={{ left: 30, right: 20 }}>
                <XAxis type="number" tick={{ fontSize: 11, fill: "var(--muted-foreground)" }} />
                <YAxis type="category" dataKey="name" width={70} tick={{ fontSize: 11, fill: "var(--muted-foreground)" }} />
                <Tooltip contentStyle={{ background: "var(--card)", border: "1px solid var(--border)", borderRadius: 8 }}
                         labelStyle={{ color: "var(--foreground)" }} />
                <Bar dataKey="n" radius={4}>
                  {taxonomy.map((x, i) => <Cell key={i} fill={x.fill} />)}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </CardContent>
          <CardContent className="pt-0">
            <How storeKey="chessstats.how.taxonomy">
              <Def term={t("what's counted")}>{t("every single move of every game in the window, bucketed by the engine label it earned (green = the engine agreed, red/orange = it didn't). Counts, not percentages — a long window just makes every bar longer.")}</Def>
              <Def term={t("why it matters")}>{t("the shape of the pile is the diagnosis: a tall excellent/good column with a fat blunder spike means solid play that occasionally collapses; a wide inaccuracy base means small leaks all game.")}</Def>
            </How>
          </CardContent>
        </Card>

        {/* clock pressure */}
        <Card>
          <CardHeader className="py-3"><CardTitle className="text-base">{t("error rate under clock pressure")}</CardTitle></CardHeader>
          <CardContent className="h-56">
            {clock.length === 0 ? <p className="text-sm text-muted-foreground">{t("no clock data")}</p> : (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={clock} margin={{ left: -15, right: 10 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
                  <XAxis dataKey="bucket" tick={{ fontSize: 11, fill: "var(--muted-foreground)" }} />
                  <YAxis tick={{ fontSize: 11, fill: "var(--muted-foreground)" }} />
                  <Tooltip contentStyle={{ background: "var(--card)", border: "1px solid var(--border)", borderRadius: 8 }}
                           labelStyle={{ color: "var(--foreground)" }}
                           formatter={(v) => [`${(Number(v) * 100).toFixed(1)}%`, t("big errors/ply")]} />
                  <Bar dataKey="error_rate" fill="var(--warning)" radius={4} />
                </BarChart>
              </ResponsiveContainer>
            )}
          </CardContent>
          <CardContent className="pt-0">
            <How storeKey="chessstats.how.clock">
              <Def term={t("the bars")}>{t("your error rate per speed of play: of all the moves you made with that much clock left, how big a share were blunders or mistakes. Buckets: under 10 s, 10–30 s, over 30 s.")}</Def>
              <Def term={t("reading it")}>{t("only real if one bucket is clearly higher than the others — a flat set means your errors are about position difficulty, not the clock.")}</Def>
            </How>
          </CardContent>
        </Card>
      </div>

      {/* where in the game the damage happens (phase, not piece) */}
      <Card>
        <CardHeader className="py-3">
          <CardTitle className="text-base">{t("big errors by game phase")}</CardTitle>
          <p className="text-xs text-muted-foreground">
            {t("phases are counted by material, not move number: opening while 28+ pieces are on the board, endgame below 16 · red = blunder, orange = mistake")}
          </p>
        </CardHeader>
        <CardContent className="h-48">
          {(() => {
            const phases = ["opening", "middlegame", "endgame"]
              .map((ph) => ({
                phase: t(ph),
                blunder: err?.by_phase.filter((e) => e.phase === ph && e.label === "blunder").reduce((a, b) => a + b.n, 0) ?? 0,
                mistake: err?.by_phase.filter((e) => e.phase === ph && e.label === "mistake").reduce((a, b) => a + b.n, 0) ?? 0,
              }))
              .filter((r) => r.blunder + r.mistake > 0);
            if (phases.length === 0) return <p className="text-sm text-muted-foreground">{t("no data")}</p>;
            return (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={phases} margin={{ left: -15, right: 10 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />
                  <XAxis dataKey="phase" tick={{ fontSize: 11, fill: "var(--muted-foreground)" }} />
                  <YAxis tick={{ fontSize: 11, fill: "var(--muted-foreground)" }} />
                  <Tooltip contentStyle={{ background: "var(--card)", border: "1px solid var(--border)", borderRadius: 8 }}
                           labelStyle={{ color: "var(--foreground)" }} />
                  <Bar dataKey="blunder" name={t("blunders")} stackId="e" fill="#c0392b" radius={[0, 0, 0, 0]} />
                  <Bar dataKey="mistake" name={t("mistakes")} stackId="e" fill="#e8722c" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            );
          })()}
        </CardContent>
      </Card>
      {repeatHover && repeatPeek == null && (
        <PlyHoverPreview move={repeatToMove(repeatHover.repeat)}
                         ownerColor={repeatColor(repeatHover.repeat)}
                         players={undefined}
                         anchor={repeatHover.rect} />
      )}
      {repeatPeek && (
        <OpeningRepeatPeek repeat={repeatPeek}
                           onClose={() => setRepeatPeek(null)}
                           onOpenGame={repeatPeek.example_game_id != null
                             ? () => {
                                 const g = repeatPeek.example_game_id!;
                                 const p = repeatPeek.ply;
                                 setRepeatPeek(null);
                                 onOpen(g, p);
                               }
                             : undefined} />
      )}
      {err2 && <p className="text-sm text-destructive">{err2}</p>}
    </div>
  );
}
