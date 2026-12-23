// Common resume layouts, to test that a resume PDF made anywhere can be imported.
// data.layout picks one; the content is the same for all of them.
#let data = json(sys.inputs.at("data", default: "data.json"))
#let b = data.basics
#let layout = data.layout
#let months = ("January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December")
#let day(d, digits: false) = {
  if d == none { return "Present" }
  let (year, month) = d.split("-")
  if digits { month + "/" + year } else { months.at(int(month) - 1).slice(0, 3) + " " + year }
}
#let bare(u) = u.replace(regex("^https?://"), "").trim("/", at: end)
#let range(e, digits: false) = day(e.start_date, digits: digits) + " – " + day(e.end_date, digits: digits)

#set page(paper: "a4", margin: 0.7in)
#set text(font: "New Computer Modern", size: 10pt)
#set list(marker: [•])

// Company first, place on the right, then the title and dates. Headings in letter-spaced capitals.
#let company-first = {
  let section(title) = block(above: 1.2em, text(weight: "bold", size: 11pt, tracking: 0.2em, upper(title)))
  align(center)[
    #text(size: 22pt, weight: "bold")[#upper(b.name)] \
    #b.phone · #link("mailto:" + b.email)[#b.email] · #link(b.profiles.at(0).url)[GitHub] · #link(b.profiles.at(1).url)[LinkedIn] · #b.location
  ]
  section("Work Experience")
  for j in data.experience {
    block(above: 0.9em)[*#j.company* #h(1fr) #j.location \ _#j.position _ #h(1fr) _#range(j)_]
    list(..j.highlights.map(h => [#h.text]))
  }
  section("Education")
  for e in data.education {
    block[*#e.institution* #h(1fr) #e.location \ _#e.study_type in #e.area _ #h(1fr) _#range(e)_]
  }
  section("Projects")
  for p in data.projects {
    block(above: 0.9em)[*#p.name* | _#p.keywords.join(", ")_]
    list(..p.highlights.map(h => [#h.text]))
  }
  section("Technical Skills")
  for g in data.skills [*#g.name*: #g.keywords.join(", ") \ ]
}

// A narrow left column with contact, skills and education; experience beside it.
#let sidebar = {
  set text(font: "DejaVu Sans Mono", size: 7.5pt)
  let section(title) = block(above: 1.4em, below: 0.7em, text(weight: "bold", size: 10pt, title))
  text(size: 20pt, weight: "bold", b.name)
  linebreak()
  text(size: 9pt, b.label)
  grid(
    columns: (30%, 1fr),
    column-gutter: 2em,
    [
      #section("Contact")
      #b.email \ #b.phone \ #b.location
      #section("Skills")
      #for g in data.skills [*#g.name*: #g.keywords.join(", ") \ ]
      #section("Education")
      #for e in data.education [*#e.institution* \ #e.study_type in #e.area \ #range(e)]
    ],
    [
      #section("Profile")
      #b.summary
      #section("Experience")
      #for j in data.experience [
        *#j.position* | #j.company \ #range(j)
        #list(..j.highlights.map(h => [#h.text]))
      ]
      #section("Certifications")
      Certified Kubernetes Administrator, 2024
    ],
  )
}

// Typed like an email: one font, no bold, dashes for bullets, no hanging indent.
#let plain = {
  set text(font: "Libertinus Serif", size: 11pt)
  let section(title) = block(above: 1.4em, upper(title))
  [#b.name \ Email: #b.email \ Phone: #b.phone \ Address: #b.location \ #bare(b.url)]
  section("Professional Summary")
  b.summary
  section("Employment History")
  for j in data.experience {
    block(above: 1em)[#j.position, #j.company, #range(j, digits: true)]
    for h in j.highlights { "- " + h.text; linebreak() }
  }
  section("Education")
  for e in data.education [#e.study_type in #e.area, #e.institution, #day(e.start_date).slice(4) - #day(e.end_date).slice(4) \ ]
  section("Skills")
  data.skills.map(g => g.keywords).flatten().join(", ")
}

// As FlowCV exports it: every bullet is a speck of text drawn on top of the first word, dates and
// places share the right edge, and skills and languages sit in two columns.
#let builder = {
  set text(size: 9pt)
  let section(title) = block(above: 1.4em, below: 0.8em, text(weight: "bold", size: 12pt, upper(title)))
  let bullets(items) = for h in items {
    block(above: 0.7em, inset: (left: 15pt))[#place(dx: 0.3pt, dy: 4.5pt, text(size: 0.75pt)[•])#h.text]
  }
  text(size: 20pt, weight: "bold", b.name)
  linebreak()
  [#b.email #h(2em) #b.phone #h(2em) #b.location]
  section("Professional Experience")
  for j in data.experience {
    block(above: 1em)[*#j.position*, _#j.company _ #h(1fr) #range(j, digits: true) | #j.location]
    bullets(j.highlights)
  }
  section("Projects")
  for p in data.projects {
    block(above: 1em)[*#p.name*, _#p.keywords.join(", ")_]
    bullets(p.highlights)
  }
  section("Education")
  for e in data.education {
    block[*#e.study_type in #e.area*, _#e.institution _ #h(1fr) #range(e, digits: true) | #e.location]
  }
  section("Skills")
  grid(columns: (1fr, 1fr), row-gutter: 0.8em, ..data.skills.map(g => [*#g.name* — #g.keywords.join(", ")]))
  section("Languages")
  grid(
    columns: (1fr, 1fr),
    row-gutter: 0.8em,
    [*Arabic* — Native/Bilingual], [*English* — Fluent],
    [*French* — Fluent], [*Turkish* — Conversational],
  )
}

#(company-first: company-first, sidebar: sidebar, plain: plain, builder: builder).at(layout)
