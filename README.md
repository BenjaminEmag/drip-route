# Drip Route

An outfit planner for GTA VI that runs on your own PC. Dress Jason or Lucia in 3D with the clothes, hair, tattoos and
makeup from **your own copy of the game**, save looks, compare them side by side and make a shopping list.

**No game files come with this project**, and it does not download or upload any. You take the clothes out of your own
copy on a setup screen that runs [gta6-extractor](https://github.com/BenjaminEmag/gta6-extractor) for you, and the site
shows them on your computer.

<p align="center"><img src="docs/jason-and-lucia.jpg" width="640" alt="Jason in a palm shirt and cream pants next to Lucia in a coral top and cargo pants, at sunset"></p>

| | |
| :---: | :---: |
| ![The site in light mode: Jason with the shelf of tops](docs/light.jpg) | ![The site in dark mode: Lucia with the shelf of jackets](docs/dark.jpg) |

![Lucia with a platinum and pink lob, and the shelf of hairstyles](docs/hair.jpg)

*Screenshots at full picture detail, with some extra skin and hair detail that setup does not make, so yours can look a
little plainer.*

## What you need

- Windows 10 or 11 and your own installed copy of GTA VI
- [Node.js](https://nodejs.org) 22 or newer
- Chrome or Edge, up to date
- Free disk space: from a few GB to tens of GB for the clothes, depending on the picture size you choose

## Set it up

1. Download this project (green **Code** button, then **Download ZIP**) and unpack it.
2. Double-click `Drip Route.cmd`. The first time, the setup screen opens.
3. Choose the folder your game is in, on any drive. Then choose what to take, how detailed
   the pictures are and where to save, and press **Extract everything**.
4. When it is done, press **Open Drip Route**. From then on `Drip Route.cmd` opens it at <http://localhost:8770>.
   Close the black window to stop it.

Taking everything out can take hours. The game is only read. You can stop and start again with the same folder to go on
where it stopped. The first time, setup downloads `gta6-extract.exe` from its releases on GitHub and checks that it is the
right file; to skip that, put it beside `Drip Route.cmd` yourself.

Already have the clothes? Press **Use clothes I already have**, or run `node website/server.js --open "E:\my-clothes"`.

Optional, for faster shelves: `node website/make-pics.js`, then `node website/make-fast.js` with your clothes folder after it.

## What to expect

- Items have their name, price and shop where these are known. Some places are still unknown, and some may be wrong.
- Poses are the site's own, not the game's.
- This is a fan project under development. Some pieces will look different from the game.

## Changing it

The page is `website/index.html`. The 3D part is `website/src`; after a change there, run `website/build.sh`
(it needs Node.js and an internet connection) to make `website/viewer.js` again.

Please do not open issues or pull requests that contain game files, renders in bulk, or anything taken out of the game.

## License and credits

The code is under the [GNU General Public License, version 3](LICENSE). It builds on the work of
[SixNG](https://github.com/holdmysocks/SixNG) and [OpenVI](https://github.com/TheoBIET/OpenVI).

Item names, prices, shops and places were gathered from the work of others. Thank you to
[gta6-runtime-hashes](https://github.com/shyncf-source/gta6-runtime-hashes), the contributors of
[GTA Wiki](https://gta.wiki/w/Clothing_in_GTA_VI), AllThings.How, MeowDB, Dexerto, Game8, GTA 6 Guides, GTA6Gang and the
other guides listed at the bottom of the site. `website/catalog.js` holds lists from GTA Wiki under
[CC BY-NC-SA 3.0](https://creativecommons.org/licenses/by-nc-sa/3.0/): no commercial use.

If something here is yours and you want it changed or removed, open an issue and it will be. See [NOTICE](NOTICE) for all of it.

A fan project, not affiliated with or endorsed by Rockstar Games or Take-Two Interactive. The game, its characters and
its clothes belong to them.
