// Stint interview prep brief. Page 1 is the brief; the archived job description follows.
#let data = json(sys.inputs.at("data", default: "data.json"))

#set document(title: "Interview brief: " + data.company + ", " + data.role)
#set page(paper: "us-letter", margin: (x: 0.65in, y: 0.6in))
#set text(font: "Libertinus Serif", size: 10pt, lang: "en", ligatures: false, hyphenate: false)
#set par(leading: 0.5em, spacing: 0.6em)
#set list(marker: [•], indent: 0.2em, body-indent: 0.45em, spacing: 0.4em)

#let section(title) = block(above: 1em, below: 0.45em)[
  #text(size: 11.5pt, weight: "bold")[#title]
  #v(-0.6em)
  #line(length: 100%, stroke: 0.4pt)
]
#let muted(body) = text(fill: rgb("#5b6670"), body)

#text(size: 17pt, weight: "bold")[#data.company] \
#text(size: 12pt)[#data.role] \
#muted[
  Stage: #data.status.
  #if data.applied_at != none [Applied #data.applied_at.]
  #if data.version_id != none [Resume sent: version #data.version_id#if data.pdf_sha != none [, PDF #data.pdf_sha]. ]
  Generated #data.generated.
]

#for note in data.notes [#muted[#note] \ ]

#let missing = data.requirements.filter(r => r.coverage == "missing")
#let cut = data.requirements.filter(r => r.coverage == "cut")
#let shown = data.requirements.filter(r => r.coverage == "shown")

#if missing.len() > 0 {
  section("Gaps: asked for, not on anything you've verified")
  [Prepare an honest answer for each: what you'd need to learn, or the nearest thing you have done.]
  list(..missing.map(r => [*#r.keyword*]))
}

#if cut.len() > 0 {
  section("Real experience you cut from this version")
  [You can bring these up; they are in your master resume.]
  list(..cut.map(r => [*#r.keyword*: #r.evidence.at(0).text]))
}

#if shown.len() > 0 {
  section("On the resume you sent: expect follow-ups")
  list(..shown.map(r => [*#r.keyword*: #r.evidence.at(0).text]))
}

#if data.timeline.len() > 0 {
  section("Email so far")
  list(..data.timeline.map(t => [#t.date: #t.subject#if t.status != none [ #muted[(#t.status)]]]))
}

#if data.jd != none and data.jd.trim() != "" {
  pagebreak()
  section("Job description, as archived")
  set text(size: 9.5pt)
  data.jd
}
