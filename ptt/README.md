# Appel (ptt) — création r1

- **Version :** 1.1.0
- **Date :** 2026-12-18
- **Adresse :** https://imbertjules.github.io/r1-creations/ptt/
- **Source :** `ptt/index.html`, `ptt/style.css`, `ptt/app.js`, `ptt/creation.json`, `ptt/VERSION`
- **QR :** `qr/ptt.html` (page plein écran) — contenu JSON dans `qr/ptt.json`

## Ce que fait la carte

- **Un seul appui** sur le bouton latéral ouvre une **session d écoute continue** ; un second appui
  la ferme. Aucun bouton à maintenir.
- Le micro reste ouvert (`getUserMedia`, disponible dans une création : le SDK officiel cite les
  technologies web mobiles standard pour micro, caméra et haut-parleur).
- La transcription est continue (`webkitSpeechRecognition`, `continuous: true`) ; si le moteur
  coupe après un silence, il est relancé tout seul, sans appui.
- Fin de phrase = 1,2 s sans nouveau résultat : la phrase part par `PluginMessageHandler`
  (`useLLM: true`, `wantsR1Response: true`). La réponse est affichée **et lue par le haut-parleur
  du r1**.
- La reconnaissance est suspendue pendant que le r1 parle, puis reprise automatiquement.
- Fin de session : second appui, ou 90 s sans parole. La reprise d écoute après une réponse
  repart de zéro pour la veille.
- Une réponse longue s affiche en entier et se fait défiler à la molette ; le micro est
  refermé si la session se ferme avant la réponse de `getUserMedia`.
- États visuels : anneau orange pulsé = écoute, anneau jaune = réflexion, anneau vert = réponse.
- Replis : champ texte si la voix est refusée ou indisponible ; bouton clavier.

## Commandes

- Bouton latéral : ouvre / ferme la session d écoute.
- Appui long : maintenu comme ancien déclencheur (ouvre la session si elle est fermée).
- Appui sur le micro ou touche Entrée / Espace : même bascule (test bureau).
- Molette : fait défiler la réponse quand elle dépasse l écran.

## Pas de case à cocher

La carte n'a pas de liste : le bouton latéral ouvre et ferme la session d'écoute. Une case
n'aurait rien à marquer, elle n'est donc pas ajoutée.

## Forme

Textes affichés sans apostrophe ni forme élidée ; accents permis. Taille fixe 240 × 282 px.
Source complète dans ce dossier ; aucune dépendance externe, aucun backend.

## Versionnage

Tag git : `ptt-v1.1.0`. L historique détaillé est dans `CHANGELOG.md`. Pour retrouver une
version antérieure : `git checkout ptt-vX.Y.Z -- ptt/`.
