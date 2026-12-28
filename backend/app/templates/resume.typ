// Stint: ATS-safe single-column resume template.
//
// Data arrives as JSON (validated by app.schemas.resume.ResumeDocument) via
//   typst compile --input data=data.json main.typ out.pdf
// Rules that keep the text layer machine-readable:
//   * one column, no tables, text boxes or icons-as-text;
//   * ligatures and hyphenation off, so extracted words match the source exactly;
//   * values are inserted as strings (#value), never evaluated as Typst markup.

#let data = json(sys.inputs.at("data", default: "data.json"))
#let b = data.basics

#let opt(d, key) = d.at(key, default: none)
#let months = ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")
#let fmt-date(d) = {
  if d == none { return "Present" }
  let parts = d.split("-")
  if parts.len() >= 2 { months.at(int(parts.at(1)) - 1) + " " + parts.at(0) } else { parts.at(0) }
}
#let date-range(start, end) = {
  if start == none and end == none { "" }
  else if start == none or start == end { fmt-date(end) }
  else { fmt-date(start) + " – " + fmt-date(end) }
}
#let bare(u) = u.replace(regex("^https?://"), "").trim("/", at: end)

#set document(title: b.name + " - Resume", author: b.name)
#set page(paper: "us-letter", margin: (x: 0.6in, y: 0.55in))
#set text(font: "Libertinus Serif", size: 10.5pt, lang: "en", ligatures: false, hyphenate: false)
#set par(justify: false, leading: 0.5em, spacing: 0.6em)
#set list(marker: [•], indent: 0.3em, body-indent: 0.45em, spacing: 0.45em)

#let section(title) = block(above: 1.1em, below: 0.55em, width: 100%)[
  #text(size: 11.5pt, weight: "bold")[#upper(title)]
  #v(-0.55em)
  #line(length: 100%, stroke: 0.5pt)
]

#let entry-head(left, right) = block(above: 0.75em, below: 0.35em)[#left #h(1fr) #right]

#let bullets(items) = if items.len() > 0 {
  list(..items.map(it => [#it.text]))
}

// ---------------------------------------------------------------- header
#align(center)[
  #text(size: 19pt, weight: "bold")[#b.name]
  #if opt(b, "label") != none [ \ #text(size: 11pt)[#b.label] ]
]

#{
  let parts = ()
  parts.push(link("mailto:" + b.email)[#b.email])
  if opt(b, "phone") != none { parts.push([#b.phone]) }
  if opt(b, "location") != none { parts.push([#b.location]) }
  if opt(b, "url") != none { parts.push(link(b.url)[#bare(b.url)]) }
  for p in b.profiles { parts.push(link(p.url)[#bare(p.url)]) }
  // box() keeps each item on one line: a URL split across lines is unreadable to parsers.
  align(center, parts.map(box).join([ | ]))
}

#if opt(b, "summary") != none {
  section("Summary")
  [#b.summary]
}

// ---------------------------------------------------------------- experience
#if data.experience.len() > 0 {
  section("Experience")
  for job in data.experience {
    let head = if opt(job, "url") != none [*#job.position*, #link(job.url)[#job.company]] else [*#job.position*, #job.company]
    entry-head(head, date-range(job.start_date, opt(job, "end_date")))
    if opt(job, "location") != none {
      block(above: 0em, below: 0.35em, text(style: "italic")[#job.location])
    }
    bullets(job.highlights)
  }
}

// ---------------------------------------------------------------- projects
#if data.projects.len() > 0 {
  section("Projects")
  for p in data.projects {
    let head = if opt(p, "url") != none [*#p.name* | #link(p.url)[#bare(p.url)]] else [*#p.name*]
    entry-head(head, date-range(opt(p, "start_date"), opt(p, "end_date")))
    if opt(p, "description") != none { block(above: 0em, below: 0.35em)[#p.description] }
    if p.keywords.len() > 0 {
      block(above: 0em, below: 0.35em)[_Tech:_ #p.keywords.join(", ")]
    }
    bullets(p.highlights)
  }
}

// ---------------------------------------------------------------- education
#if data.education.len() > 0 {
  section("Education")
  for e in data.education {
    entry-head([*#e.institution*], date-range(opt(e, "start_date"), opt(e, "end_date")))
    if opt(e, "location") != none {
      block(above: 0em, below: 0.3em, text(style: "italic")[#e.location])
    }
    let line = e.study_type + " in " + e.area
    if opt(e, "score") != none { line += " - " + e.score }
    block(above: 0em, below: 0.35em)[#line]
    if e.courses.len() > 0 {
      block(above: 0em, below: 0.35em)[_Courses:_ #e.courses.join(", ")]
    }
  }
}

// ---------------------------------------------------------------- volunteering
#let volunteering = data.at("volunteering", default: ()) // versions from before the section
#if volunteering.len() > 0 {
  section("Volunteering")
  for v in volunteering {
    let head = if opt(v, "url") != none [*#v.position*, #link(v.url)[#v.organization]] else [*#v.position*, #v.organization]
    entry-head(head, date-range(v.start_date, opt(v, "end_date")))
    if opt(v, "location") != none {
      block(above: 0em, below: 0.35em, text(style: "italic")[#v.location])
    }
    bullets(v.highlights)
  }
}

// ---------------------------------------------------------------- skills
#if data.skills.len() > 0 {
  section("Skills")
  for g in data.skills {
    block(above: 0em, below: 0.4em)[*#g.name:* #g.keywords.join(", ")]
  }
}
