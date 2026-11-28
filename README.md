# 3WAND — mise à jour et réglages depuis le navigateur

Pages en ligne : **https://dmtvision.github.io/3wand-web/**

- `index.html` : réglages de la baguette 3WAND et du dongle 3WAND LINK (modes, préréglages, appairage).
- `flash.html` : installation et mise à jour du firmware.
- Chrome ou Edge sur ordinateur, en USB. Pas de logiciel à installer.

Ce dépôt ne contient que les pages et les fichiers compilés du firmware. Le code source n'est pas publié.

## Secours
Si la mise à jour échoue :
- **Baguette** : USB branché, maintenir BOOT et appuyer sur RESET (trous d'épingle côte à côte), puis relancer `flash.html`.
- **Dongle** : maintenir PAIR en branchant l'USB, puis relancer `flash.html`.

Brancher un seul appareil à la fois et choisir le bon produit sur la page.

## Composants tiers
Le firmware compilé inclut :
- ESP-IDF (Espressif, Apache 2.0) ;
- Arduino-ESP32 (Espressif, LGPL 2.1) ;
- TinyUSB (MIT).

La page `flash.html` charge ESP Web Tools (Apache 2.0) depuis unpkg.com.
