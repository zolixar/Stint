// DELIBERATELY BAD layout used by tests: experience and projects side by side.
// Line-based extractors read across both columns and interleave bullets, which the
// ATS stress-test must flag (bullets_missing / reading_order).
#let data = json(sys.inputs.at("data", default: "data.json"))
#let b = data.basics
#set page(paper: "us-letter", margin: 0.5in)
#set text(font: "Libertinus Serif", size: 10pt, ligatures: false, hyphenate: false)

#let bare(u) = u.replace(regex("^https?://"), "").trim("/", at: end)
#align(center)[
  #text(size: 16pt, weight: "bold")[#b.name] \
  #b.email | #b.phone | #b.location | #bare(b.url) \
  #b.profiles.map(p => bare(p.url)).join(" | ")
]

#grid(
  columns: (1fr, 1fr),
  column-gutter: 1.5em,
  [
    *EXPERIENCE*
    #for job in data.experience [
      *#job.position*, #job.company
      #list(..job.highlights.map(it => [#it.text]))
    ]
  ],
  [
    *PROJECTS*
    #for p in data.projects [
      *#p.name*
      #list(..p.highlights.map(it => [#it.text]))
    ]
  ],
)
