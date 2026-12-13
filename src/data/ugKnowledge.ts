/**
 * ──────────────────────────────────────────────
 *  UNIVERSITY OF GHANA — KAY'S KNOWLEDGE FILE
 * ──────────────────────────────────────────────
 *
 * Curated from the official University of Ghana pages in December 2026
 * (ug.edu.gh, admissions.ug.edu.gh, aad.ug.edu.gh). Figures marked
 * "2026/2027" belong to that cycle — Kay must always say which cycle a
 * number came from and send people to the official page for anything
 * current (fees, deadlines, cut-offs).
 */

export interface UgLink {
  label: string;
  url: string;
}

export interface UgSection {
  id: string;
  title: string;
  keywords: string[];
  summary: string;
  facts: string[];
  links?: UgLink[];
}

export const UG_SECTIONS: UgSection[] = [
  {
    id: "overview",
    title: "Overview",
    keywords: ["university of ghana", "ug", "legon", "about", "profile", "overview", "premier", "students", "population", "ranking"],
    summary:
      "The University of Ghana (UG), popularly called Legon, is Ghana's premier university.",
    facts: [
      "Founded on 11 August 1948 as the University College of the Gold Coast; became the University of Ghana on 1 October 1961 by Act 79 of Parliament.",
      "Main campus is at Legon, about 13 km northeast of Accra. 'Legon' comes from the Ga words for 'hill of knowledge'.",
      "Motto: 'Integri Procedamus' — we proceed with integrity.",
      "Runs a collegiate system with four colleges — Basic and Applied Sciences, Education, Health Sciences, Humanities — plus the School of Graduate Studies and the Office of International Programmes.",
      "Official figures published on ug.edu.gh (2026): 63,646 undergraduate students, 9,509 postgraduate students, 667 international students from over 70 countries, and 6,565 faculty and staff.",
      "Strategic Plan 2024–2029 priorities: transformative student experience, impactful research, commitment to faculty and staff, engagement and partnerships, sustainable resource mobilisation and stewardship.",
      "Offers regular undergraduate and graduate degrees, distance education, mature access, diploma/HND top-up and international study-abroad programmes.",
    ],
    links: [
      { label: "Official website", url: "https://www.ug.edu.gh" },
      { label: "About UG", url: "https://www.ug.edu.gh/about-ug/overview" },
    ],
  },
  {
    id: "history",
    title: "History",
    keywords: ["history", "founded", "1948", "1961", "asquith", "elliot", "balme", "nkrumah", "danquah", "origin"],
    summary: "UG began in 1948 as the University College of the Gold Coast and became a full university in 1961.",
    facts: [
      "The Asquith Commission (set up in 1943) recommended university colleges in British colonies; the Elliot Commission then proposed two university colleges — one in the Gold Coast and one in Nigeria.",
      "The Gold Coast, led by Dr J.B. Danquah, pushed for its own college after Britain initially favoured a single college at Ibadan.",
      "The University College of the Gold Coast was founded by Ordinance on 11 August 1948. Its first Principal was Mr David Mowbray Balme.",
      "For 13 years it taught for University of London external degrees under a 'special relationship', with London approving courses and awarding degrees.",
      "In the 1960–61 academic year the College Council asked for university status. Following an International Commission, the University of Ghana was established by Act 79 on 1 October 1961.",
      "Dr Kwame Nkrumah, then President of Ghana, became the first Chancellor; Nana Kobina Nketsia IV was the interim Vice-Chancellor.",
    ],
    links: [{ label: "UG history", url: "https://www.ug.edu.gh/about-ug/history" }],
  },
  {
    id: "campuses",
    title: "Campuses and halls",
    keywords: ["campus", "campuses", "legon", "korle", "korle-bu", "accra city", "kumasi", "takoradi", "hostel", "hall", "accommodation", "housing", "commonwealth", "volta", "akuafo", "sarbah"],
    summary: "UG's main campus is Legon, with Korle-Bu, Accra City, Kumasi and Takoradi campuses.",
    facts: [
      "Legon (main campus): central administration, most colleges and schools, the Balme Library and the traditional halls. About 13 km northeast of Accra.",
      "Korle-Bu campus: home of the College of Health Sciences, the University of Ghana Medical School and the teaching hospital environment.",
      "Accra City Campus: mainly Arts and Business Administration programmes, designed for working and city-based students.",
      "Kumasi and Takoradi City Campuses: run programmes including BSc Administration and education-related courses.",
      "Five traditional halls on Legon campus: Legon, Volta, Commonwealth, Akuafo and Mensah Sarbah.",
      "Newer residence facilities include VALCO Trust Hostel (1997), Jubilee Hall (1998), International Students Hostels (1999), Hilla Limann Hall, Alexander Adum Kwapong Hall, Jean Nelson Aka Hall (2010) and Elizabeth Frances B. Sey Hall (2012).",
      "On-campus accommodation is subject to availability; UGEL hostels and private hostels around Legon supplement the halls.",
    ],
    links: [
      { label: "Legon campus", url: "https://www.ug.edu.gh/campus/main" },
      { label: "Accommodation", url: "https://www.ug.edu.gh/aad/accomodation" },
    ],
  },
  {
    id: "colleges",
    title: "Colleges and schools",
    keywords: ["college", "colleges", "school", "faculty", "department", "programme", "programmes", "courses", "cbas", "coe", "chs", "coh", "business", "law", "engineering", "medicine", "humanities", "education", "science"],
    summary: "UG is organised into four colleges, each containing schools, institutes and departments.",
    facts: [
      "College of Basic and Applied Sciences (CBAS): School of Agriculture, School of Biological Sciences, School of Engineering Sciences, School of Physical and Mathematical Sciences, School of Veterinary Medicine, School of Nuclear and Allied Sciences, plus institutes such as the Institute of Applied Science and Technology and the Biotechnology Centre.",
      "College of Education (CoE): School of Education and Leadership, School of Information and Communication Studies, School of Continuing and Distance Education, and the Legon Centre for Educational Research and Policy.",
      "College of Health Sciences (CHS): University of Ghana Medical School, University of Ghana Dental School, School of Public Health, School of Nursing and Midwifery, School of Pharmacy, School of Biomedical and Allied Health Sciences, Noguchi Memorial Institute for Medical Research and the West African Genetic Medicine Centre.",
      "College of Humanities (CoH): University of Ghana Business School, School of Law, School of Arts, School of Languages, School of Social Sciences, School of Performing Arts, plus institutes and centres including ISSER, the Institute of African Studies, RIPS, LECIAD and the Centre for Gender Studies and Advocacy.",
      "Popular undergraduate areas include Medicine (MBChB), Dental Surgery, Pharmacy, Nursing, Midwifery, Law (LLB), Business Administration, Computer Science, Engineering Sciences, Actuarial Science, Psychology, Agriculture, Arts and Education.",
      "The full programme catalogue with requirements is at ug.edu.gh/programme-catalogue.",
    ],
    links: [
      { label: "Colleges and schools", url: "https://www.ug.edu.gh/academics/colleges-schools" },
      { label: "Programme catalogue", url: "https://www.ug.edu.gh/programme-catalogue" },
    ],
  },
  {
    id: "admissions",
    title: "Undergraduate admissions",
    keywords: ["admission", "admissions", "apply", "application", "entry", "requirement", "requirements", "wassce", "sssce", "aggregate", "mature", "international", "transfer", "hnd", "diploma", "first choice"],
    summary: "Entry is mainly through WASSCE/SSSCE with an aggregate of 24 or better for regular programmes (30 for distance).",
    facts: [
      "Ghanaian WASSCE/SSSCE applicants need credit passes (A1–C6 in WASSCE, A–D in SSSCE) in English, Core Mathematics, Integrated Science/Core Science and Social Studies, plus three elective subjects.",
      "Aggregate limits: not more than 24 for regular admission; not more than 30 for distance education.",
      "For science-related programmes the aggregate uses English, Core Mathematics, Integrated Science and three science electives (Social Studies is excluded). For non-science programmes it uses English, Core Mathematics, Social Studies and three Arts/Business electives (Integrated Science is excluded).",
      "Strict first-choice programmes include MBChB, Bachelor of Dental Surgery, Doctor of Pharmacy, BSc Nursing, BSc Midwifery, BSc Business Administration, LLB, Doctor of Veterinary Medicine, BSc Computer Science, BSc Computer Engineering, BSc Information Technology and BSc Biomedical Engineering.",
      "Health-science applicants must pick science programmes for their second and third choices. Applicants choosing BSc Administration or LLB as first choice are advised to pick a BA bouquet as second choice.",
      "Other accepted routes: Cambridge A/O Levels, International Baccalaureate (IB), mature access, diploma/HND to degree top-up, distance education and international admission.",
      "Applications are accepted only inside the official window on admissions.ug.edu.gh. The 2026/2027 window opened on 16 April 2026; most Ghanaian undergraduate applications closed on 8 September 2026, with selected health programmes closing on 24 July 2026.",
      "For the next cycle, check the portal and the deadlines page — dates change every year.",
    ],
    links: [
      { label: "Undergraduate admissions", url: "https://admissions.ug.edu.gh/undergraduate/overview" },
      { label: "Entry requirements", url: "https://admissions.ug.edu.gh/undergraduate/entry-requirements" },
      { label: "Deadlines", url: "https://admissions.ug.edu.gh/deadlines" },
      { label: "International applicants", url: "https://admissions.ug.edu.gh/international" },
    ],
  },
  {
    id: "cutoffs",
    title: "Cut-off points (2026/2027)",
    keywords: ["cut off", "cut-off", "cutoff", "points", "aggregate", "medicine", "mbchb", "law", "llb", "nursing", "pharmacy", "engineering", "computer science", "business", "competitive"],
    summary: "2026/2027 first-choice cut-offs for the most competitive UG programmes.",
    facts: [
      "Medicine (MBChB): 7. Dental Surgery: 9. Doctor of Pharmacy: 10.",
      "Nursing: 15. Midwifery: 18. Medical Laboratory Sciences: 12. Public Health: 9. Physiotherapy: 15.",
      "Law (LLB): 6. BSc Business Administration: 9 (fee-paying 11). Bachelor of Arts: 15 (fee-paying 18); BA with a business subject: 11.",
      "Computer Science: 7. Computer Engineering: 7. Biomedical Engineering: 7. Actuarial Science: 9. Information Technology: 8.",
      "B.Ed. Information and Communication Technology: 11. B.Ed. Computer Science: 9. Most other B.Ed. programmes: 24.",
      "Distance education: BA 30, BSc Administration 30, BSc Information Technology 24. Accra City Campus BA and BSc Administration: 24.",
      "These are 2026/2027 first-choice figures; fee-paying and second-choice columns can differ. The full official table is on the cut-off page.",
    ],
    links: [
      { label: "Full cut-off table", url: "https://admissions.ug.edu.gh/undergraduate/cut-off" },
    ],
  },
  {
    id: "fees",
    title: "Fees and financial aid",
    keywords: ["fee", "fees", "cost", "tuition", "payment", "pay", "financial aid", "scholarship", "hostel fee", "residential"],
    summary: "Fees differ by college, programme and residency; the official schedule is published as PDFs each year.",
    facts: [
      "Academic fees vary for Ghanaian and international students, and by programme and college. UG publishes the 2026/2027 schedule as separate PDFs for the College of Education, College of Basic and Applied Sciences, College of Health Sciences, College of Humanities, UGBS special programmes, city campuses and sandwich programmes.",
      "To register for the first semester a student must pay at least 50% of academic fees; 100% is required before second-semester registration.",
      "Residential fees must be paid in full (100%) before the semester.",
      "Do not quote a single 'UG fee' from memory — amounts differ by programme and change every year. Send the person to the official schedule of fees page.",
      "Financial aid: the Student Financial Aid Office (established August 2000) helps needy but bright Ghanaian students with financial assistance.",
    ],
    links: [
      { label: "Schedule of fees 2026/2027", url: "https://www.ug.edu.gh/aad/schedule-fees" },
      { label: "Financial aid", url: "https://www.ug.edu.gh/financialaid" },
    ],
  },
  {
    id: "calendar",
    title: "Academic calendar (2026/2027)",
    keywords: ["calendar", "semester", "date", "dates", "registration", "exams", "examination", "resit", "holiday", "vacation", "matriculation", "teaching", "2026", "2027"],
    summary: "Key 2026/2027 first-semester dates from the official UG calendar.",
    facts: [
      "Online course registration and add/drop: 19 October – 6 November 2026.",
      "Level 100 students report 19–25 October 2026 and attend orientation 21–23 October 2026; continuing students report 19–25 October 2026.",
      "Teaching begins Monday 26 October 2026; matriculation is Saturday 31 October 2026.",
      "Interim assessment: 23 November – 6 December 2026. Christmas break: 24 December 2026 – 3 January 2027.",
      "Teaching ends 15 January 2027; revision 18–22 January 2027; first-semester examinations 23 January – 14 February 2027.",
      "Supplementary re-sit examinations for second-semester courses: 15–28 February 2027. Inter-semester break: 15 February – 10 March 2027.",
      "Law, Medicine, Dental School, Biomedical and Allied Health Sciences, Veterinary Medicine, Nursing and Midwifery, and Pharmacy may follow different dates because their semesters run longer.",
      "The second-semester calendar is published separately on the UG academic calendar page.",
    ],
    links: [
      { label: "Academic calendar", url: "https://www.ug.edu.gh/academics/calendar" },
    ],
  },
  {
    id: "student-life",
    title: "Student life",
    keywords: ["student life", "life", "hostel", "hall", "src", "sports", "clubs", "societies", "library", "wifi", "hospital", "counselling", "cafeteria", "food", "balme"],
    summary: "Campus life at Legon combines halls, sports, societies, the Balme Library and support services.",
    facts: [
      "Students use the Balme Library (balme.ug.edu.gh), Sakai (sakai.ug.edu.gh) and the STS portal (sts.ug.edu.gh).",
      "Support services include the University Hospital, careers and counselling services, postal and banking services, eateries, shops and copy centres.",
      "Sports facilities and the Sports and Wellness Directorate support recreation and competition; the SRC leads student governance and societies.",
      "Free wireless internet is available on campus, alongside academic resources in colleges, schools, institutes and departments.",
      "Housing: traditional halls, Jubilee, Hilla Limann, Alexander Adum Kwapong, Jean Nelson Aka, Elizabeth Frances B. Sey, International Students Hostels and UGEL hostels (subject to availability).",
      "Financial aid through the Student Financial Aid Office helps Ghanaian students who need support.",
    ],
    links: [
      { label: "Student life", url: "https://www.ug.edu.gh/student-life" },
      { label: "Balme Library", url: "https://balme.ug.edu.gh" },
    ],
  },
  {
    id: "leadership",
    title: "Leadership",
    keywords: ["leadership", "chancellor", "vice-chancellor", "vc", "registrar", "provost", "dean", "administration", "who runs"],
    summary: "UG's principal officers (official leadership page, December 2026).",
    facts: [
      "Chancellor: Mrs Mary Chinery-Hesse.",
      "Vice-Chancellor: Professor Nana Aba Appiah Amfo.",
      "Pro Vice-Chancellor, Academic and Student Affairs: Prof. Gordon Akanzuwine Awandare.",
      "Pro Vice-Chancellor, Research, Innovation and Development: Prof. Samuel Nii Ardey Codjoe.",
      "Registrar: Mr Michael Opare Atuah.",
      "Provosts: College of Health Sciences — Prof. Alfred Edwin Yawson; College of Education — Prof. Samuel Nii Ardey Codjoe; College of Humanities — Prof. Joseph Awetori Yaro; College of Basic and Applied Sciences — Prof. Sandow Mark Yidana.",
      "Leadership changes; confirm current officers on the official leadership page.",
    ],
    links: [
      { label: "Leadership", url: "https://www.ug.edu.gh/about-ug/leadership" },
    ],
  },
  {
    id: "research",
    title: "Research and institutes",
    keywords: ["research", "institute", "institutes", "noguchi", "waccbip", "wacci", "wagmc", "pada", "journal", "innovation", "centre", "center"],
    summary: "UG hosts major research institutes and focuses on malaria, climate adaptation, food production and development policy.",
    facts: [
      "Research institutes and centres include the Noguchi Memorial Institute for Medical Research (NMIMR), the West African Centre for Cell Biology of Infectious Pathogens (WACCBIP), the West Africa Centre for Crop Improvement (WACCI), the West African Genetic Medicine Centre (WAGMC) and the Centre for Tropical, Clinical Pharmacology and Therapeutics.",
      "Four priority research areas: malaria research; trans-disciplinary research into climate-change adaptation; enhancing food production and processing; development policy and poverty monitoring and evaluation.",
      "The Pan-African Doctoral Academy (PADA) supports doctoral training, and UG publishes its journals through journals.ug.edu.gh.",
      "The Research and Innovation Directorate (rid.ug.edu.gh) coordinates research support.",
    ],
    links: [
      { label: "Research overview", url: "https://www.ug.edu.gh/research/overview" },
      { label: "UG journals", url: "https://journals.ug.edu.gh" },
    ],
  },
  {
    id: "contacts",
    title: "Contacts",
    keywords: ["contact", "contacts", "phone", "email", "address", "location", "map", "admissions office", "international office", "portal", "website"],
    summary: "Official UG contact details and student portals.",
    facts: [
      "Postal address: P.O. Box LG 25, Legon-Accra, Ghana.",
      "Main switchboard: +233 (0)302 213850 / +233 30 2213820. Public Affairs: pad@ug.edu.gh.",
      "Admissions Office: admissions@ug.edu.gh; applications at admissions.ug.edu.gh.",
      "International Programmes Office: International House, Annie Jiagge Road, P.O. Box LG 586, Accra; +233-30-3957066; arip@ug.edu.gh / sip@ug.edu.gh.",
      "Student portals: sts.ug.edu.gh (STS), ienabler.ug.edu.gh (MIS), sakai.ug.edu.gh (Sakai), balme.ug.edu.gh (library).",
      "Main campus is at Legon, about 13 km northeast of central Accra. Socials: @UnivofGh on X, Instagram, Facebook and TikTok.",
    ],
    links: [
      { label: "Contact UG", url: "https://www.ug.edu.gh/contact-us" },
      { label: "Admissions portal", url: "https://admissions.ug.edu.gh" },
    ],
  },
];

export const UG_TOPIC_IDS = UG_SECTIONS.map((section) => section.id);

export function getUgSection(id: string): UgSection | undefined {
  return UG_SECTIONS.find((section) => section.id === id);
}

/**
 * Pick the sections that best match a free-text question. Long keywords
 * score higher so "cut off points" beats a stray "ug".
 */
export function resolveUgSections(input?: string, limit = 3): UgSection[] {
  const query = (input ?? "").toLowerCase().trim();
  if (!query) return [getUgSection("overview")!];

  const scored = UG_SECTIONS.map((section) => {
    let score = 0;
    for (const keyword of section.keywords) {
      if (!query.includes(keyword)) continue;
      score += keyword.length >= 6 ? 3 : keyword.length >= 3 ? 2 : 1;
    }
    return { section, score };
  })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score);

  if (scored.length === 0) return [getUgSection("overview")!];
  return scored.slice(0, limit).map((entry) => entry.section);
}

function renderSection(section: UgSection): string {
  const lines = section.facts.map((fact) => `• ${fact}`);
  const links = (section.links ?? []).map((link) => `• ${link.label}: ${link.url}`);
  return [`## ${section.title}`, section.summary, ...lines, ...(links.length ? ["Official links:", ...links] : [])].join("\n");
}

export interface UgKnowledgeResult {
  title: string;
  text: string;
  topics: string[];
}

/**
 * Build the tool answer. `topic` wins when it is a valid id; otherwise the
 * free-text question decides. Unknown questions fall back to the overview.
 */
export function formatUgKnowledge(topic?: string, question?: string): UgKnowledgeResult {
  const requested = (topic ?? "").trim().toLowerCase();
  const sections = getUgSection(requested)
    ? [getUgSection(requested)!]
    : resolveUgSections(question);

  const title =
    sections.length === 1 ? `University of Ghana — ${sections[0].title}` : "University of Ghana";

  return {
    title,
    text: sections.map(renderSection).join("\n\n"),
    topics: sections.map((section) => section.id),
  };
}
