# Art assets (life mode)

Every image below is optional: the game ships with generated placeholders and swaps in real art when it finds it.
The full brief, with prompts and the style line, is in the "Sky Runner — art asset brief" doc.

    python3 tools/build_artpack.py <folder>     # -> public/assets/art/pack.b64.json, then rebuild

| Kind | Names | Size |
| --- | --- | --- |
| Portraits (transparent PNG) | portrait_{nova,tomas,kai,lena,ada,hale}_{neutral,happy,worried} | 1100 x 1300 |
| Homes | home_{pod,flat,penthouse}_{day,night} | 2560 x 1440 |
| Story scenes | scene_{office,pod,garage,hospital,canyon,stadium} | 2560 x 1440 |
| Logos (transparent PNG) | logo_{kestrel,cabs,league,patrol,aurex,aurora} | 1024 x 1024 |
| Title (optional) | keyart, logo_game | 2560 x 1440 / 1024 x 1024 |

A missing mood falls back to that character's neutral portrait. The city is fictional (Halcyon): no real places or brands.
