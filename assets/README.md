# Assets

| File               | What it is                                                                                         |
| ------------------ | -------------------------------------------------------------------------------------------------- |
| `logo.svg`         | The logo. Also the site's icon.                                                                    |
| `logo-240.png`     | The logo at 240×240, for Product Hunt.                                                             |
| `social-card.html` | Source of `social-card.png`.                                                                       |
| `social-card.png`  | 1280×640, shown when a link to the site is shared (and usable as the repository's social preview). |

The PNGs are rendered from these files with Chrome (or Chromium), run from this folder. On
macOS, `chrome` is `"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"`.

```sh
printf '<body style="margin:0"><img src="logo.svg" width="240" height="240">' > logo.html
chrome --headless --hide-scrollbars --default-background-color=00000000 \
  --window-size=240,240 --screenshot=logo-240.png logo.html
chrome --headless --hide-scrollbars --window-size=1280,640 \
  --screenshot=social-card.png social-card.html
rm logo.html
```
