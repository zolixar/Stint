// typst compile --ppi 72 icon.typ icon.png, then drop the alpha channel: iOS rounds the corners itself.
#set page(width: 1024pt, height: 1024pt, margin: 0pt, fill: rgb("#1d2327"))
#place(center + horizon, dy: -18pt, text(font: "Libertinus Serif", size: 760pt, weight: "bold", fill: rgb("#f7f8f6"))[S])
#place(center + horizon, dy: 326pt, rect(width: 460pt, height: 28pt, fill: rgb("#2457c5")))
