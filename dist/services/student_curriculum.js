import { supabase, canUseSupabase, canUseDrizzle, recordSupabaseSuccess, recordSupabaseFailure, recordDrizzleSuccess, recordDrizzleFailure, withTimeout } from '../db/operations/shared.js';
import { getProfile } from '../db/operations/user.js';
import { buildDeterministicClassId, extractGradeNumber, normalizeBoard, normalizeGrade, normalizeGradeKey, resolveClassRow } from '../db/operations/class.js';
import { normalizeSubjectName } from '../db/operations/curriculum.js';
const BOARD_NOTES = {
    CBSE: 'NCERT / CBSE conceptual and application framework',
    ICSE: 'ICSE / CISCE analytical and descriptive syllabus',
    BSEB: 'BSEB Bihar State Board structured curriculum',
    WBBSE: 'WBBSE West Bengal Board structured syllabus',
    DBSE: 'DBSE Delhi Board competency-based curriculum',
    CAIE: 'Cambridge International curriculum standards',
};
function makeId(prefix, gradeNum, board, slug) {
    const cleanSlug = slug.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
    return `${prefix}_c${gradeNum}_${board.toLowerCase()}_${cleanSlug}`;
}
const GRADE_SYLLABI = {
    5: {
        Mathematics: [
            ['Large Numbers & Place Value', 'Indian and International place value systems, rounding, and Roman numerals', 'Easy', [
                    ['Indian vs International Numeration', 'Crores, millions, face value, and place value comparisons'],
                    ['Rounding & Roman Numerals', 'Estimating large numbers and converting I–M Roman symbols'],
                ]],
            ['Four Operations & BODMAS', 'Multi-digit arithmetic, word problems, and order of operations', 'Easy', [
                    ['BODMAS Order of Operations', 'Simplifying brackets, division, multiplication, addition, subtraction'],
                    ['Multi-Digit Word Problems', 'Unitary reasoning and multi-step arithmetic applications'],
                ]],
            ['Factors, Multiples, HCF & LCM', 'Divisibility rules, prime factor trees, common factors, and multiples', 'Medium', [
                    ['Prime Factorization & Divisibility', 'Factor trees and divisibility tests for 2, 3, 5, 9, 10, 11'],
                    ['HCF & LCM Applications', 'Finding greatest common divisor and least common multiple'],
                ]],
            ['Fractions & Decimal Numbers', 'Equivalent fractions, mixed fractions, and decimal place arithmetic', 'Medium', [
                    ['Operations on Fractions', 'Adding, subtracting, multiplying, and comparing unlike fractions'],
                    ['Decimals & Conversions', 'Converting fractions to decimals and decimal word problems'],
                ]],
            ['Percentage, Profit & Average', 'Percentages out of 100, averages, and basic profit/loss calculation', 'Medium', [
                    ['Percentages & Averages', 'Converting fractions/decimals to % and computing arithmetic mean'],
                    ['Cost Price, Selling Price & Profit', 'Computing profit, loss, and simple unit cost problems'],
                ]],
            ['Perimeter, Area, Volume & Data', 'Angles, triangle types, rectangle/square area, cuboid volume, and graphs', 'Medium', [
                    ['Angles & Mensuration', 'Protractor measurement, perimeter, area, and unit cube volume'],
                    ['Pictographs & Bar Charts', 'Organizing survey counts and reading scaled bar charts'],
                ]],
        ],
        Physics: [
            ['Measurement, Motion & Force', 'Length/mass/time units, push/pull forces, and everyday motion', 'Easy', [
                    ['Standard Units & Instruments', 'Measuring metre, kilogram, second, and temperature scales'],
                    ['Push, Pull & Friction Basics', 'How balanced and unbalanced forces start or stop motion'],
                ]],
            ['Simple Machines & Work', 'Levers, pulleys, inclined planes, wedges, screws, and wheel-axle', 'Easy', [
                    ['Classes of Levers', 'Fulcrum, load, effort in Class I, II, and III levers'],
                    ['Pulleys & Inclined Planes', 'Reducing effort when lifting loads using simple machines'],
                ]],
            ['Light, Shadows & Reflections', 'Luminous sources, opaque/translucent/transparent materials, and eclipses', 'Easy', [
                    ['Formation of Shadows & Eclipses', 'Solar and lunar eclipse geometry and rectilinear light'],
                    ['Plane Mirror Reflections', 'Bouncing light rays and lateral inversion basics'],
                ]],
            ['Sound & Vibrations', 'How vibrating objects make sound, loudness, pitch, and noise control', 'Easy', [
                    ['Production & Propagation of Sound', 'Vibrations travelling through solids, liquids, and air'],
                    ['Pleasant Sound vs Noise', 'Protecting ears and reducing noise pollution'],
                ]],
            ['Magnets & Basic Circuits', 'Magnetic poles, compass navigation, dry cells, bulbs, and switches', 'Medium', [
                    ['Magnetic Materials & Compass', 'Attraction, repulsion, and Earth North-South alignment'],
                    ['Torch Bulb & Switch Circuit', 'Open vs closed loops and conductors vs insulators'],
                ]],
            ['Solar System & Space Exploration', 'Sun, eight planets, Moon phases, satellites, and gravity basics', 'Easy', [
                    ['Planets & Moon Phases', 'Inner rocky vs outer gas planets and waxing/waning Moon'],
                    ['Earth Rotation & Revolution', 'Day/night cycle and changing seasons across hemispheres'],
                ]],
        ],
        Chemistry: [
            ['States of Matter & Molecules', 'Solids, liquids, gases, particle arrangement, and phase changes', 'Easy', [
                    ['Properties of Solids, Liquids & Gases', 'Shape, volume, compressibility, and particle spacing'],
                    ['Melting, Boiling & Condensation', 'How heating and cooling transform matter between states'],
                ]],
            ['Air, Atmosphere & Gases', 'Layers of atmosphere and roles of nitrogen, oxygen, and carbon dioxide', 'Easy', [
                    ['Composition of Air', '78% nitrogen, 21% oxygen, CO2, water vapour, and trace gases'],
                    ['Respiration & Burning', 'Role of oxygen in combustion and photosynthesis exchange'],
                ]],
            ['Water, Solubility & Purification', 'Universal solvent, filtration, decantation, boiling, and conservation', 'Easy', [
                    ['Soluble vs Insoluble Substances', 'Sugar, salt, sand in water and saturation basics'],
                    ['Safe Drinking Water Methods', 'Sedimentation, filtration, chlorination, and boiling'],
                ]],
            ['Physical & Chemical Changes', 'Reversible physical changes vs irreversible chemical reactions', 'Medium', [
                    ['Reversible Physical Changes', 'Dissolving salt, stretching rubber, and cutting paper'],
                    ['Irreversible Chemical Changes', 'Rusting of iron, souring milk, and burning wood'],
                ]],
            ['Rocks, Minerals & Soils', 'Igneous, sedimentary, metamorphic rocks, mineral ores, and soil layers', 'Easy', [
                    ['Three Families of Rocks', 'Granite, basalt, limestone, sandstone, marble, and slate'],
                    ['Topsoil Conservation', 'Preventing erosion through afforestation and terrace farming'],
                ]],
            ['Natural Fibres, Plastics & Safety', 'Cotton, silk, wool, biodegradable waste, and eco-friendly recycling', 'Easy', [
                    ['Plant & Animal Fibres', 'Spinning cotton/jute and shearing wool from fibres to fabric'],
                    ['3Rs Waste Stewardship', 'Reducing, reusing, and recycling non-biodegradable materials'],
                ]],
        ],
        Biology: [
            ['Plant Reproduction & Seed Dispersal', 'Parts of flower, pollination, germination, and wind/water dispersal', 'Easy', [
                    ['Seed Structure & Germination', 'Cotyledons, embryo, moisture, warmth, and air for sprouting'],
                    ['Wind, Water & Animal Dispersal', 'How seeds travel to new habitats and reduce overcrowding'],
                ]],
            ['Human Skeleton & Muscular System', 'Skull, ribcage, backbone, joints, and voluntary/involuntary muscles', 'Easy', [
                    ['Joints & Movement Mechanics', 'Ball-and-socket, hinge, pivot, and gliding joints'],
                    ['Muscles & Tendons', 'Contracting/relaxing biceps, triceps, and cardiac muscle'],
                ]],
            ['Nervous System & Sense Organs', 'Brain lobes, spinal cord, reflex action, eye, ear, and skin care', 'Medium', [
                    ['Brain, Nerves & Reflexes', 'Sensory and motor nerves connecting body to brain'],
                    ['Eye, Ear & Taste Buds', 'How sense organs detect light, sound, and chemicals'],
                ]],
            ['Food, Nutrition & Deficiency Diseases', 'Balanced diet, vitamins, minerals, and deficiency prevention', 'Easy', [
                    ['Carbohydrates, Proteins & Vitamins', 'Energy-giving, bodybuilding, and protective food groups'],
                    ['Prevention of Deficiency Diseases', 'Night blindness, scurvy, rickets, goitre, and hygiene'],
                ]],
            ['Animal Habitats & Adaptations', 'Forest, desert, polar, aquatic adaptations, hibernation, and camouflage', 'Easy', [
                    ['Breathing & Body Coverings', 'Gills, spiracles, lungs, scales, feathers, and fur'],
                    ['Migration & Camouflage', 'Seasonal animal movement and predator-prey survival'],
                ]],
            ['Communicable Diseases & First Aid', 'Airborne/waterborne microbes, vaccination, sanitation, and safety', 'Medium', [
                    ['Microbes & Immunity Basics', 'Preventing infections with clean water and immunizations'],
                    ['Everyday First Aid Principles', 'Treating minor cuts, burns, sprains, and nosebleeds'],
                ]],
        ],
        'Computer Science': [
            ['Generations of Computers & Hardware', 'Mechanical calculators to modern chips, CPU, ALU, CU, and peripherals', 'Easy', [
                    ['Evolution of Computing Devices', 'Abacus, Analytical Engine, vacuum tubes to microprocessors'],
                    ['Input, Processing & Output Cycle', 'Keyboards, scanners, printers, CPU, and monitors'],
                ]],
            ['Computer Memory & File Management', 'RAM vs ROM, KB/MB/GB storage, folders, and file extensions', 'Easy', [
                    ['Primary vs Secondary Storage', 'Volatile RAM, read-only ROM, SSDs, and cloud drives'],
                    ['Organizing Folders & Files', 'Creating, renaming, copying, and searching files safely'],
                ]],
            ['Word Processing & Digital Documents', 'Formatting text, page setup, tables, and visual document design', 'Easy', [
                    ['Typography & Page Layout', 'Headings, alignment, margins, lists, and headers/footers'],
                    ['Tables & Illustrated Reports', 'Inserting structured tables and captions into reports'],
                ]],
            ['Spreadsheets & Basic Formulas', 'Rows, columns, cell addresses, SUM, AVERAGE, and simple charts', 'Medium', [
                    ['Cells, Ranges & Formatting', 'Navigating worksheets cleanly with structured headers'],
                    ['Basic Arithmetic Formulas', 'Using =SUM() and =AVERAGE() for marksheets'],
                ]],
            ['Flowcharts & Block Coding Logic', 'Sequencing, loops, events, and conditional blocks in Scratch', 'Medium', [
                    ['Drawing Simple Flowcharts', 'Start, input, step, decision, and stop flowchart boxes'],
                    ['Sprites, Loops & Broadcasts', 'Animating sprites using repeat loops and if-then blocks'],
                ]],
            ['Internet, Email & Digital Citizenship', 'Web browsers, search keywords, safe passwords, and netiquette', 'Easy', [
                    ['Safe Web Searching', 'Evaluating trustworthy sources and using safe search terms'],
                    ['Cyber Safety & Passwords', 'Protecting personal data and polite online communication'],
                ]],
        ],
        'Social Science': [
            ['Earth Maps, Continents & Oceans', 'Globes vs maps, scales, symbols, seven continents, and five oceans', 'Easy', [
                    ['Reading Atlas Maps & Scales', 'Compass directions, legends, colour codes, and distance scale'],
                    ['Continents & Oceans Overview', 'Major landmasses and ocean basins across hemispheres'],
                ]],
            ['Latitudes, Longitudes & Climate Zones', 'Equator, tropics, prime meridian, heat zones, and world climates', 'Medium', [
                    ['Parallels & Meridians Grid', 'Locating cities using latitude degrees N/S and longitude E/W'],
                    ['Torrid, Temperate & Frigid Zones', 'Why temperature varies with distance from the Equator'],
                ]],
            ['Major Landforms & Natural Regions', 'Mountains, plateaus, plains, rivers, rainforests, and deserts', 'Easy', [
                    ['Formation of Landforms', 'Fold mountains, river valleys, deltas, and coastal plains'],
                    ['Life Across Climatic Regions', 'Equatorial forests, grasslands, and tundra adaptations'],
                ]],
            ['Early Societies & Ancient Heritage', 'Stone Age tools, early farming settlements, monuments, and scripts', 'Easy', [
                    ['Hunter-Gatherers to Farmers', 'Wheel invention, pottery, and river valley villages'],
                    ['Cultural Heritage & Monuments', 'Preserving historical architecture and manuscripts'],
                ]],
            ['Freedom Struggle Milestones', 'Early Indian reform movements, 1857 uprising, and key freedom leaders', 'Medium', [
                    ['Social Reformers & 1857', 'Key leaders fighting colonial rule and social injustice'],
                    ['Path to Independence', 'Non-violent mass movements and Independence in 1947'],
                ]],
            ['Governance, UN & Civic Duties', 'Local civic services, Indian Parliament basics, and United Nations', 'Easy', [
                    ['Democracy & Civic Responsibility', 'Elections, fundamental duties, and community care'],
                    ['United Nations & Global Peace', 'Role of UNESCO, UNICEF, and WHO worldwide'],
                ]],
        ],
        English: [
            ['Nouns, Pronouns & Determiners', 'Common/proper/abstract/collective nouns, personal pronouns, articles', 'Easy', [
                    ['Kinds of Nouns & Number', 'Singular/plural irregular nouns and possessive forms'],
                    ['Articles & Demonstratives', 'Using a, an, the, this, those accurately'],
                ]],
            ['Verbs, Tenses & Modals', 'Simple, continuous, and perfect tenses across present, past, and future', 'Medium', [
                    ['Simple & Continuous Tenses', 'Time markers and progressive verb forms'],
                    ['Modal Auxiliaries & Subject Agreement', 'Can, may, must, should, and singular-plural agreement'],
                ]],
            ['Adjectives, Adverbs & Prepositions', 'Degrees of comparison, adverb placement, time/place prepositions', 'Easy', [
                    ['Positive, Comparative & Superlative', 'Regular and irregular comparison forms in context'],
                    ['Prepositions of Time & Position', 'In, on, at, between, among, beneath, and through'],
                ]],
            ['Reading Comprehension & Inference', 'Locating explicit facts, inferring character traits, and main ideas', 'Medium', [
                    ['Skimming & Scanning Texts', 'Identifying topic sentences and supporting details'],
                    ['Contextual Clues & Morals', 'Deducing meanings of unfamiliar words from passages'],
                ]],
            ['Story & Paragraph Writing', 'Topic sentences, sequencing events, dialogue punctuation, and letters', 'Easy', [
                    ['Informal Letters & Paragraphs', 'Clear structure with opening, body, and closing'],
                    ['Creative Story Expansion', 'Turning visual prompts into vivid narrative scenes'],
                ]],
            ['Synonyms, Antonyms, Idioms & Poetics', 'Prefix/suffix roots, similes, rhyming verse, and homophones', 'Easy', [
                    ['Homophones & Root Words', 'Prefixes un-/dis-/re- and commonly confused word pairs'],
                    ['Poetic Rhythm & Similes', 'Recognizing rhyme scheme and vivid comparison'],
                ]],
        ],
    },
    6: {
        Mathematics: [
            ['Knowing Our Numbers & Whole Numbers', 'Number line properties, commutativity, associativity, and patterns', 'Easy', [
                    ['Whole Number Properties', 'Closure, commutative, and distributive calculation shortcuts'],
                    ['Estimation & Roman System', 'Nearest tens/hundreds rounding and multi-step problems'],
                ]],
            ['Playing with Numbers & Integers', 'Prime/composite numbers, Sieve of Eratosthenes, negative numbers', 'Medium', [
                    ['Prime Factorization, HCF & LCM', 'Word problems linking HCF and LCM of numbers'],
                    ['Adding & Subtracting Integers', 'Number line representation and directed integer operations'],
                ]],
            ['Fractions, Decimals & Ratios', 'Improper/mixed fractions, decimal arithmetic, ratio and unitary method', 'Medium', [
                    ['Fraction & Decimal Equivalence', 'Comparing, adding, and subtracting decimal fractions'],
                    ['Proportion & Unitary Method', 'Solving proportional cost, speed, and quantity problems'],
                ]],
            ['Basic Geometry & Elementary Shapes', 'Points, rays, intersecting lines, polygons, triangles, and quadrilaterals', 'Easy', [
                    ['Angles, Perpendiculars & Polygons', 'Classifying acute, obtuse, reflex angles and triangles'],
                    ['Circles, Chords & 3D Nets', 'Radius, diameter, arc, sector, and net diagrams'],
                ]],
            ['Mensuration: Perimeter, Area & Symmetry', 'Perimeter of polygons, area of irregular/square/rect figures, mirror lines', 'Medium', [
                    ['Perimeter & Area Formulas', 'Calculating fencing cost and floor tiling areas'],
                    ['Lines of Symmetry', 'Reflective symmetry in regular polygons and letters'],
                ]],
            ['Introduction to Algebra & Data Handling', 'Matchstick patterns, variables, simple equations, and bar graphs', 'Medium', [
                    ['Variables & One-Step Equations', 'Translating word clues into algebraic expressions'],
                    ['Tally Tables & Scaled Bar Graphs', 'Interpreting frequency distributions and charts'],
                ]],
        ],
        Physics: [
            ['Motion & Measurement of Distances', 'Historical measurement, SI length units, rectilinear/circular/periodic motion', 'Easy', [
                    ['Accurate Curved-Line Measurement', 'SI metres, parallax error prevention, and dividers'],
                    ['Classifying Motions', 'Rectilinear, rotational, circular, and oscillatory motion'],
                ]],
            ['Light, Shadows & Pinhole Optics', 'Rectilinear propagation, pinhole inverted images, and plane mirror laws', 'Easy', [
                    ['Luminous vs Non-Luminous Objects', 'Conditions required to cast crisp shadows'],
                    ['Pinhole Camera & Reflection', 'Why pinhole images invert and plane mirror symmetry'],
                ]],
            ['Electricity & Simple Circuits', 'Cell terminals, filament bulb, open/closed switch circuits, and safety', 'Medium', [
                    ['Inside a Dry Cell & Torch', 'Positive cap, negative zinc casing, and circuit path'],
                    ['Conductors vs Insulators', 'Testing metals, graphite, wood, and rubber safely'],
                ]],
            ['Fun with Magnets & Electromagnets', 'Lodestone history, poles, attraction/repulsion, and preserving magnets', 'Easy', [
                    ['Finding Poles & Magnetic Fields', 'Iron filings patterns and directional compass uses'],
                    ['Making Temporary Magnets', 'Stroking iron with bar magnets and safe storage keepers'],
                ]],
            ['Force, Friction & Pressure Basics', 'Balanced vs unbalanced forces, gravitational pull, and contact friction', 'Medium', [
                    ['Types of Forces', 'Muscular, magnetic, electrostatic, and gravitational forces'],
                    ['Advantages & Reduction of Friction', 'Lubricants, ball bearings, and tread patterns'],
                ]],
            ['Energy Forms & Work Foundations', 'Kinetic, potential, heat, electrical energy conversions and conservation', 'Easy', [
                    ['Renewable vs Non-Renewable Sources', 'Solar, wind, hydro compared with fossil fuels'],
                    ['Energy Transformation Chains', 'Tracing energy from chemical cells to light and motion'],
                ]],
        ],
        Chemistry: [
            ['Sorting Materials into Groups', 'Appearance, hardness, solubility, lustre, density, and transparency', 'Easy', [
                    ['Physical Properties of Materials', 'Grouping metals, wood, glass, and plastics scientifically'],
                    ['Floatation & Solubility', 'Comparing material density and water solubility'],
                ]],
            ['Separation of Mixtures', 'Handpicking, threshing, winnowing, sieving, sedimentation, filtration', 'Medium', [
                    ['Solid-Solid & Insoluble Separation', 'Winnowing, magnetic separation, and decantation'],
                    ['Evaporation, Condensation & Distillation', 'Recovering dissolved salt and pure distilled water'],
                ]],
            ['Changes Around Us', 'Expansion/contraction, physical vs chemical, reversible vs irreversible', 'Easy', [
                    ['Thermal Expansion & Reversible Change', 'Fitting metal rims and melting wax/ice'],
                    ['Irreversible Chemical Processes', 'Curdling, cooking, rusting, and combustion indicators'],
                ]],
            ['Water & The Hydrological Cycle', 'Evaporation, transpiration, cloud formation, rainwater harvesting', 'Easy', [
                    ['Water Cycle Balance', 'Condensation, precipitation, groundwater recharge'],
                    ['Floods, Droughts & Conservation', 'Rooftop harvesting and preventing water scarcity'],
                ]],
            ['Air Around Us & Atmosphere', 'Composition of air, soil/aquatic oxygen, ozone shield, windmills', 'Easy', [
                    ['Oxygen in Soil & Water', 'How earthworms and aquatic fish respire dissolved oxygen'],
                    ['Atmospheric Pollution Control', 'Reducing smoke emissions and preserving clean air'],
                ]],
            ['Fibre to Fabric & Polymers Basics', 'Cotton bolls, jute retting, spinning, weaving, knitting, synthetics', 'Easy', [
                    ['Natural Plant Fibres', 'Climates suited for cotton and jute cultivation'],
                    ['Yarn Spinning & Weaving', 'Comparing loom weaving and single-yarn knitting'],
                ]],
        ],
        Biology: [
            ['Components of Food & Nutrition', 'Starch/protein/fat iodine & biuret tests, roughage, balanced diet', 'Easy', [
                    ['Nutrient Chemical Tests', 'Iodine test for starch and copper sulphate test for protein'],
                    ['Deficiency & Malnutrition', 'Role of iodine, iron, calcium, and vitamins A/B/C/D'],
                ]],
            ['Getting to Know Plants', 'Herbs, shrubs, trees, tap/fibrous roots, venation, flower anatomy', 'Easy', [
                    ['Root & Leaf Venation Patterns', 'Parallel vs reticulate venation links to root types'],
                    ['Flower Stamen & Pistil', 'Sepals, petals, anther, ovary, and ovule structure'],
                ]],
            ['Body Movements & Skeletal Mechanics', 'Human joints, ribs, cartilage, earthworm bristles, bird/fish motion', 'Medium', [
                    ['Joints, Cartilage & X-Ray', 'Hinge, pivot, ball-and-socket, and fixed cranial joints'],
                    ['Locomotion Across Animals', 'Streamlined fish bodies, snake loops, and bird wings'],
                ]],
            ['Living Organisms & Habitats', 'Biotic vs abiotic factors, camel/cactus/polar/marine adaptations', 'Easy', [
                    ['Desert, Mountain & Aquatic Traits', 'How xerophytes and hydrophytes survive extremes'],
                    ['Characteristics of Living Things', 'Growth, respiration, stimuli response, and excretion'],
                ]],
            ['Digestive & Respiratory Introductions', 'Human teeth types, oesophagus peristalsis, lungs, and diaphragm', 'Medium', [
                    ['Path of Food Through Digestion', 'Saliva, stomach acid, small intestine, and villi'],
                    ['Breathing Mechanics', 'Inhaling oxygen and exhaling CO2 via alveoli'],
                ]],
            ['Garbage In, Ecosystem Stewardship', 'Vermicomposting with redworms, landfill management, plastic bans', 'Easy', [
                    ['Composting & Soil Enrichment', 'Converting kitchen organics into nutrient humus'],
                    ['Recycling Paper & Reducing Plastic', 'Why single-use plastics harm soil microorganisms'],
                ]],
        ],
        'Computer Science': [
            ['Computer Systems & Operating Environments', 'Desktop GUI, OS roles, multitasking, and peripheral drivers', 'Easy', [
                    ['Operating System Functions', 'Managing files, memory, user interface, and hardware'],
                    ['System vs Application Software', 'Utilities, compilers, browsers, and productivity suites'],
                ]],
            ['Number Systems & Binary Foundations', 'Decimal vs binary bits, ASCII characters, and base-2 counting', 'Medium', [
                    ['Binary Place Values (1,2,4,8...)', 'Converting small decimal numbers into 8-bit binary'],
                    ['ASCII & Digital Representation', 'How computers store letters and pixels as numbers'],
                ]],
            ['Spreadsheet Formulas & Charts', 'Arithmetic cell formulas, sorting data, pie and column charts', 'Medium', [
                    ['Formulas & Cell Referencing', 'Using +, -, *, / and relative cell addresses'],
                    ['Visualizing Data with Charts', 'Choosing bar, line, and pie charts appropriately'],
                ]],
            ['Presentations & Multimedia Design', 'Slide hierarchy, visual transitions, diagrams, and clean layouts', 'Easy', [
                    ['Structuring Effective Slides', 'Concise bullets, contrast, images, and charts'],
                    ['Animations & Transitions', 'Purposeful motion cues without cluttering text'],
                ]],
            ['Algorithms, Pseudocode & Scratch', 'Writing step-by-step recipes, variables, and conditional loops', 'Medium', [
                    ['Flowchart Decisions & Loops', 'Yes/No diamond branching and repeat-until logic'],
                    ['Interactive Games in Scratch', 'Score variables, collision checks, and sprite control'],
                ]],
            ['Python / Coding First Steps & Safety', 'print(), input(), basic variables, and safe internet etiquette', 'Medium', [
                    ['Variables & Simple Output', 'Writing first text programs and debugging syntax errors'],
                    ['Cyber Hygiene & Phishing Awareness', 'Identifying suspicious links and protecting accounts'],
                ]],
        ],
        'Social Science': [
            ['Early Humans, Harappa & Vedic Era', 'Paleolithic/Neolithic life, Indus Valley cities, and Vedic society', 'Easy', [
                    ['Harappan Town Planning', 'Citadel, Great Bath, covered drains, seals, and dockyards'],
                    ['Early Republics & Mahajanapadas', 'Janapadas, tax systems, and Magadha rise'],
                ]],
            ['Ashoka, Gupta Era & Cultural Heritage', 'Mauryan administration, Kalinga & Dhamma, Gupta science and art', 'Medium', [
                    ['Mauryan Empire & Edicts', 'Ashoka inscriptions and welfare governance'],
                    ['Gupta Classical Achievements', 'Aryabhata astronomy, Kalidasa, and temple architecture'],
                ]],
            ['Earth in the Solar System & Motions', 'Globe coordinates, Earth rotation/revolution, solstices, equinoxes', 'Easy', [
                    ['Longitudes & Standard Time Zones', 'Computing IST (GMT +5:30) from 82.5° E meridian'],
                    ['Seasons, Solstices & Equinoxes', 'Axial tilt 23.5° creating summer and winter cycles'],
                ]],
            ['Major Domains & Landforms of Earth', 'Lithosphere, hydrosphere, atmosphere, biosphere, and India relief', 'Easy', [
                    ['Continents, Oceans & Plateaus', 'Himalayas, Indo-Gangetic Plains, Deccan Plateau, islands'],
                    ['Monsoon Climate & Wildlife', 'Protecting forests, mangroves, and endangered species'],
                ]],
            ['Understanding Diversity & Government', 'Cultural unity, countering prejudice, and levels of government', 'Easy', [
                    ['Equality & Anti-Discrimination', 'Constitutional safeguards against stereotypes'],
                    ['Types & Levels of Government', 'Local, State, Union tiers and democratic participation'],
                ]],
            ['Panchayati Raj & Urban Livelihoods', 'Gram Sabha, Sarpanch, Municipal Corporations, and rural work', 'Medium', [
                    ['Gram Panchayat & Zila Parishad', 'How villagers resolve water, road, and school needs'],
                    ['Municipal Governance & Services', 'Ward councillors, sanitation, and city budgets'],
                ]],
        ],
        English: [
            ['Sentence Structure & Parts of Speech', 'Subject/predicate, phrases vs clauses, transitive/intransitive verbs', 'Easy', [
                    ['Transitive & Intransitive Verbs', 'Identifying direct and indirect objects accurately'],
                    ['Kinds of Sentences', 'Assertive, interrogative, imperative, and exclamatory'],
                ]],
            ['Tenses, Modals & Agreement', 'Perfect vs continuous aspect and concord rules with collective nouns', 'Medium', [
                    ['Present & Past Perfect Tense', 'Expressing completed past actions before a reference time'],
                    ['Subject-Verb Concord', 'Agreement with each, every, neither, and either'],
                ]],
            ['Active & Passive Voice Foundations', 'Converting simple and continuous active sentences to passive voice', 'Medium', [
                    ['Agent & Object Shifting', 'Retaining tense integrity when shifting to passive'],
                    ['When Passive Voice Fits Best', 'Scientific process descriptions and formal notices'],
                ]],
            ['Reading Comprehension & Inference', 'Factual, inferential, and vocabulary-in-context passage questions', 'Medium', [
                    ['Inferring Tone & Author Purpose', 'Distinguishing facts from opinions in articles'],
                    ['Unseen Poetry Appreciation', 'Stanza meaning, alliteration, personification, and simile'],
                ]],
            ['Notice, Diary & Formal Letter Writing', 'School notice format, diary entries, and leave/permission letters', 'Easy', [
                    ['Structured Notice & Message Box', 'Date, heading, concise details, and issuer name'],
                    ['Formal & Informal Letters', 'Salutation, formal request tone, and clean sign-off'],
                ]],
            ['Vocabulary, Prefix-Suffix & Idioms', 'Synonyms, antonyms, idioms, proverbs, and spelling rules', 'Easy', [
                    ['Contextual Idioms & Phrasal Verbs', 'Using common idioms meaningfully in original sentences'],
                    ['Word Formation & Homonyms', 'Distinguishing multiple-meaning words across contexts'],
                ]],
        ],
    },
    7: {
        Mathematics: [
            ['Integers, Fractions & Decimals', 'Multiplication/division of integers, reciprocating fractions, decimal division', 'Easy', [
                    ['Integer Sign Laws & Distributive Rule', 'Multiplying negative integers and BODMAS simplification'],
                    ['Multiplying & Dividing Fractions', 'Reciprocals and decimal place alignment'],
                ]],
            ['Rational Numbers & Exponents', 'Standard form of rational numbers, laws of exponents, scientific notation', 'Medium', [
                    ['Rational Numbers Between Numbers', 'Ordering and performing four operations on rationals'],
                    ['Laws of Exponents & Powers', 'Product, quotient, power-of-power, and zero exponent rules'],
                ]],
            ['Simple Equations & Algebraic Expressions', 'Linear equation transposition, terms, coefficients, like/unlike terms', 'Medium', [
                    ['Solving Word Equations', 'Setting up and solving linear equations with variables'],
                    ['Adding & Subtracting Polynomials', 'Grouping like terms and evaluating expressions'],
                ]],
            ['Lines, Angles & Triangle Properties', 'Supplementary/vertical angles, transversal lines, angle sum, Pythagoras', 'Medium', [
                    ['Parallel Lines & Transversals', 'Corresponding, alternate interior, and co-interior angles'],
                    ['Exterior Angle & Pythagoras Theorem', 'Angle sum 180° and right-triangle hypotenuse theorem'],
                ]],
            ['Comparing Quantities: Profit & Interest', 'Percentage change, discount, GST basics, and Simple Interest I=PRT/100', 'Medium', [
                    ['Percent Gain/Loss & Unitary Ratios', 'Computing cost price, profit %, and equivalent ratios'],
                    ['Simple Interest Calculations', 'Finding principal, rate, time, and total amount'],
                ]],
            ['Symmetry, Mensuration & Data Handling', 'Area of parallelogram/triangle, circle circumference/area, mean/median/mode', 'Medium', [
                    ['Circle Circumference & Area', 'Using pi*d and pi*r^2 plus parallelogram/triangle areas'],
                    ['Mean, Median, Mode & Double Bars', 'Measures of central tendency and chance experiments'],
                ]],
        ],
        Physics: [
            ['Heat, Temperature & Transfer Modes', 'Clinical/lab thermometers, conduction, convection, radiation, thermos flask', 'Easy', [
                    ['Thermometers & Heat Scales', 'Celsius-Fahrenheit relationships and mercury vs digital'],
                    ['Conduction, Convection & Radiation', 'Land breeze, sea breeze, and dark vs shiny surfaces'],
                ]],
            ['Motion, Speed & Distance-Time Graphs', 'Uniform vs non-uniform motion, speedometer, odometer, pendulum period', 'Medium', [
                    ['Speed Calculations & Unit Conversions', 'Converting km/h to m/s (x 5/18) and average speed'],
                    ['Simple Pendulum & D-T Graphs', 'Reading slope of distance-time graphs cleanly'],
                ]],
            ['Electric Current & Its Effects', 'Circuit symbols, Nichrome heating effect, fuses, MCBs, and electromagnets', 'Medium', [
                    ['Heating Effect & Electric Fuse', 'Why low-melting alloy wires protect home circuits'],
                    ['Electromagnets & Electric Bell', 'Coil turns, soft iron core, and bell armature circuit'],
                ]],
            ['Light: Mirrors, Lenses & Spectrum', 'Plane/concave/convex mirrors, magnifying lenses, and Newton prism disc', 'Medium', [
                    ['Concave vs Convex Mirrors & Lenses', 'Real inverted vs virtual erect images and car headlights'],
                    ['Dispersion of Sunlight', 'Seven rainbow colours recombining through Newton disc'],
                ]],
            ['Winds, Storms & Cyclones', 'Air pressure expansion, monsoon winds, thunderstorm updrafts, cyclones', 'Easy', [
                    ['High-Speed Winds & Low Pressure', 'Why heated air rises and creates wind currents'],
                    ['Cyclone Eye & Safety Measures', 'Anatomy of tropical cyclones and anemometer readings'],
                ]],
            ['Sound Reflection & Measurement', 'Vibration frequency, echo basics, audible range 20 Hz–20 kHz', 'Easy', [
                    ['Pitch, Loudness & Amplitude', 'How frequency controls pitch and amplitude sets volume'],
                    ['Reflection & Absorbers', 'Hard-surface echoes vs soundproofing in auditoriums'],
                ]],
        ],
        Chemistry: [
            ['Acids, Bases & Salts', 'Litmus, turmeric, China rose, phenolphthalein, and neutralization', 'Medium', [
                    ['Natural & Synthetic Indicators', 'Colour shifts of litmus, methyl orange, phenolphthalein'],
                    ['Neutralization in Daily Life', 'Antacids, soil pH treatment, and ant-sting baking soda'],
                ]],
            ['Physical & Chemical Changes', 'Crystallization of CuSO4, magnesium ribbon burning, rusting prevention', 'Easy', [
                    ['Galvanization & Alloys', 'Preventing iron rust via zinc coating and chromium steel'],
                    ['Crystallization & Precipitates', 'Obtaining pure crystals and gas evolution signs'],
                ]],
            ['Elements, Compounds & Symbols', 'Dalton symbols, valency, chemical formulae, and balancing word equations', 'Medium', [
                    ['Atoms, Molecules & Atomicity', 'Monoatomic, diatomic, and polyatomic element molecules'],
                    ['Writing Simple Chemical Formulae', 'Criss-cross valency method for binary compounds'],
                ]],
            ['Weathering, Soils & Minerals', 'Soil profile horizons, percolation rate, sandy/clayey/loamy water retention', 'Easy', [
                    ['Soil Horizons A, B, C & Bedrock', 'Humus formation and agricultural crop-soil matching'],
                    ['Percolation & Moisture Tests', 'Calculating mL/min percolation rate across soil types'],
                ]],
            ['Wastewater Story & Water Chemistry', 'Sewage contaminants, bar screens, grit tanks, aeration, sludge biogas', 'Easy', [
                    ['Wastewater Treatment Plant Stages', 'Physical filtration, biological bacteria digestion, disinfection'],
                    ['Hard vs Soft Water Basics', 'Soap lather behaviour and clean sanitation habits'],
                ]],
            ['Fuels, Combustion Basics & Silk/Wool', 'Wool processing, silk sericulture, cleaner fuels, and heat value', 'Easy', [
                    ['Animal Fibre Chemistry', 'Protein structure in wool/silk vs plant cellulose'],
                    ['Clean Energy & Conservation', 'LPG, CNG, and reducing indoor smoke pollutants'],
                ]],
        ],
        Biology: [
            ['Nutrition in Plants & Photosynthesis', 'Chloroplasts, stomata, autotrophs, saprophytes, pitcher plant, Rhizobium', 'Easy', [
                    ['Photosynthesis Raw Materials', 'CO2, water, sunlight equation producing glucose and O2'],
                    ['Symbiosis & Nitrogen Fixation', 'Lichens, leguminous Rhizobium bacteria, insectivorous plants'],
                ]],
            ['Nutrition in Animals & Digestion', 'Ingestion modes, human alimentary canal, ruminant stomach, Amoeba', 'Medium', [
                    ['Human Digestive Enzymes', 'Amylase, gastric HCl, bile juice, pancreatic digestion'],
                    ['Ruminant & Amoeba Feeding', 'Cellulose rumen digestion and pseudopodia food vacuoles'],
                ]],
            ['Respiration in Organisms', 'Aerobic vs anaerobic muscle/yeast respiration, alveoli, gills, spiracles', 'Medium', [
                    ['Cellular Energy Equations', 'Glucose breakdown with oxygen vs lactic acid/ethanol'],
                    ['Breathing Mechanics Across Species', 'Diaphragm contraction, insect tracheae, frog skin, earthworms'],
                ]],
            ['Transportation in Animals & Plants', 'RBC/WBC/platelets, arteries vs veins, heart chambers, xylem/phloem', 'Medium', [
                    ['Human Heart & Blood Vessels', 'Double flow through atria, ventricles, and valves'],
                    ['Transpiration & Vascular Tissues', 'Xylem water suction pull and phloem sugar translocation'],
                ]],
            ['Reproduction in Plants', 'Vegetative propagation, budding, spores, cross/self-pollination, zygote', 'Easy', [
                    ['Asexual Propagation Methods', 'Tubers, bulbs, yeast budding, and bread mould sporangia'],
                    ['Fertilization to Fruit & Seed', 'Pollen tube growth, ovule -> seed, ovary -> fruit'],
                ]],
            ['Forests: Lifelines & Biodiversity', 'Canopy layers, decomposers humus cycle, food webs, flood control', 'Easy', [
                    ['Producers, Consumers & Decomposers', 'Nutrient recycling and soil conservation by roots'],
                    ['Ecological Balance & Deforestation', 'Carbon sink conservation and wildlife corridors'],
                ]],
        ],
        'Computer Science': [
            ['Number Systems & Binary Arithmetic', 'Decimal, binary, octal, hexadecimal conversions and binary addition', 'Medium', [
                    ['Octal & Hexadecimal Conversions', 'Grouping 3-bit octal and 4-bit hex nibbles cleanly'],
                    ['Binary Addition Rules', 'Carries in 0+1, 1+1=10, and 1+1+1=11 calculations'],
                ]],
            ['Spreadsheet Analysis & Conditional Rules', 'MAX/MIN/COUNT functions, sorting, filtering, conditional formatting', 'Medium', [
                    ['Cell Ranges & Functions', 'Applying SUM, AVERAGE, COUNT, MIN, MAX in tables'],
                    ['Filtering & Data Charts', 'Sorting multi-column datasets and formatting graphs'],
                ]],
            ['HTML5 Tags & Web Page Structure', '<!DOCTYPE>, head, body, headings, lists, links, images, CSS styling', 'Medium', [
                    ['Core HTML5 Elements', 'Structuring articles with semantic tags, lists, and anchors'],
                    ['Inline Styling & Tables', 'Colors, fonts, image alt attributes, and bordered tables'],
                ]],
            ['Python / Block Programming Conditionals', 'Variables, data types, if-elif-else branching, and comparison operators', 'Medium', [
                    ['Relational & Logical Operators', 'Combining and, or, not in decision expressions'],
                    ['Nested If-Elif Branching', 'Writing grading, discount, and calculator programs'],
                ]],
            ['Cyber Ethics, Viruses & Malware', 'Trojans, worms, ransomware, antivirus, firewalls, digital footprint', 'Easy', [
                    ['Recognizing Malware & Scams', 'Differentiating phishing, spyware, adware, and worms'],
                    ['Firewalls & Safe Backups', 'Two-factor login hygiene and encrypted backups'],
                ]],
            ['Graphics, Animation & Computational Flow', 'Algorithms, nested loops, layers, vector vs raster resolution', 'Easy', [
                    ['Raster Pixels vs Vector Paths', 'DPI clarity vs scalable bezier graphics'],
                    ['Tracing Loop Algorithms', 'Predicting iterations and dry-run trace tables'],
                ]],
        ],
        'Social Science': [
            ['Medieval India: Delhi Sultanate & Mughals', 'Cholas, Delhi Sultans, Mansabdari system, Akbar policies, monuments', 'Medium', [
                    ['Chola Village Assemblies & Temples', 'Bronze sculpture, irrigation tanks, and Ur/Sabha councils'],
                    ['Mughal Administration & Architecture', 'Sulh-i-Kul, Todar Mal revenue, and Indo-Islamic domes'],
                ]],
            ['Bhakti, Sufi & Regional Cultures', 'Kabir, Mirabai, Guru Nanak, Chaitanya, regional languages and dance', 'Easy', [
                    ['Sants & Devotional Poetry', 'Vernacular Bhakti hymns and universal brotherhood ideals'],
                    ['Regional Craft & Music Traditions', 'Kathak, miniature painting, and temple traditions'],
                ]],
            ['Inside Our Earth & Changing Earth', 'Crust/mantle/core, rock cycle, plate tectonics, earthquakes, rivers', 'Medium', [
                    ['Lithospheric Plates & Volcanoes', 'Focus, epicentre, seismograph, and fold mountain building'],
                    ['River, Glacier & Wind Landforms', 'Meanders, ox-bow lakes, deltas, mushroom rocks, dunes'],
                ]],
            ['Atmosphere, Winds & Ocean Currents', 'Troposphere-exosphere layers, air pressure belts, tides, warm/cold currents', 'Medium', [
                    ['Layers & Greenhouse Balance', 'Troposphere weather and stratosphere ozone absorption'],
                    ['Tides & Global Ocean Currents', 'Spring/neap tides and Gulf Stream coastal effects'],
                ]],
            ['State Government & Democracy Equality', 'MLA elections, Governor, Chief Minister, Vidhan Sabha, midday meal scheme', 'Medium', [
                    ['How a State Law Is Passed', 'Majority party, opposition debate, and ministry portfolios'],
                    ['Public Health & Constitutional Equality', 'Universal adult franchise and Article 15 protections'],
                ]],
            ['Media, Advertising & Markets Around Us', 'Journalism independence, brand persuasion, weekly vs mall chains', 'Easy', [
                    ['Role of Media in Democracy', 'Balanced reporting vs commercial bias and censorship'],
                    ['Market Chains & Equal Wages', 'From wholesale mandis and weavers to retail consumers'],
                ]],
        ],
        English: [
            ['Phrases, Clauses & Sentence Synthesis', 'Noun, adjective, adverb phrases; independent vs subordinate clauses', 'Medium', [
                    ['Identifying Clause Functions', 'Distinguishing adverbial and relative clauses in context'],
                    ['Joining Sentences Cleanly', 'Using coordinating and subordinating conjunctions'],
                ]],
            ['Active & Passive Voice Mastery', 'Voice changes across simple, continuous, perfect, and modal forms', 'Medium', [
                    ['Perfect & Modal Passive Forms', 'Transforming has/had/can/must sentences accurately'],
                    ['Imperative & Question Passives', 'Let + object + be + V3 and passive wh-questions'],
                ]],
            ['Direct & Indirect Reported Speech', 'Tense backshift, pronoun shifts, time markers, reporting questions', 'Medium', [
                    ['Statements & Exclamations', 'Backshifting today/yesterday/here/now properly'],
                    ['Reporting Commands & Questions', 'Using asked/ordered/requested with if/whether/to'],
                ]],
            ['Determiners, Prepositions & Modals', 'Few/a few, little/a little, phrasal prepositions, obligation modals', 'Medium', [
                    ['Quantifiers & Subtle Articles', 'Choosing few vs a few and countable/uncountable markers'],
                    ['Modal Nuance in Context', 'May vs might, must vs ought to, used to vs would'],
                ]],
            ['Comprehension, Summarization & Editing', 'Error spotting, omission cloze passages, and analytical summaries', 'Medium', [
                    ['Grammar Error Detection', 'Checking tense consistency, prepositions, and articles'],
                    ['Precis & Inferential Comprehension', 'Condensing main arguments cleanly without copying'],
                ]],
            ['Formal Reports, Debates & Poetic Craft', 'Speech drafts, formal complaint letters, irony, and alliteration', 'Easy', [
                    ['Debate & Article Structure', 'Clear thesis hook, evidence paragraphs, and call to action'],
                    ['Figurative Language Analysis', 'Personification, alliteration, imagery, and mood'],
                ]],
        ],
    },
    8: {
        Mathematics: [
            ['Rational Numbers & Exponents', 'Closure/distributive properties, negative exponents, standard scientific form', 'Medium', [
                    ['Rational Numbers on Number Line', 'Finding infinite rationals between two given fractions'],
                    ['Negative Exponents & Standard Form', 'Converting astronomical and microscopic constants'],
                ]],
            ['Linear Equations & Simultaneous Word Models', 'Variables on both sides, cross-multiplication, age/digit problems', 'Medium', [
                    ['Solving Variables on Both Sides', 'Reducing fractional linear equations cleanly'],
                    ['Real-World Equation Modelling', 'Speed, coin ratio, perimeter, and age problems'],
                ]],
            ['Squares, Cubes & Factorisation', 'Square/cube roots by prime factors & long division, algebraic identities', 'Hard', [
                    ['Square Roots & Cube Roots', 'Long-division square root and cube-root estimation'],
                    ['Identities & Middle-Term Splitting', 'Factorizing with (a±b)², a²-b², and x²+(a+b)x+ab'],
                ]],
            ['Understanding Quadrilaterals & Polygons', 'Interior/exterior angle sums, kite, trapezium, rhombus, rectangle proofs', 'Medium', [
                    ['Exterior Angle Sum = 360°', 'Regular polygon interior angle and number of sides'],
                    ['Parallelogram, Rhombus & Rectangle', 'Diagonal bisection, perpendicularity, and congruence'],
                ]],
            ['Comparing Quantities: CI & GST', 'Discount chains, GST billing, Compound Interest (annual/half-yearly)', 'Hard', [
                    ['Profit, Discount & Tax Bills', 'Calculating marked price, successive discounts, and GST'],
                    ['Compound Interest Formula', 'A = P(1 + R/100)^n and half-yearly compounding'],
                ]],
            ['Mensuration, Proportions & Graphs', 'Area of trapezium/polygon, cylinder/cuboid TSA/LSA/volume, line graphs', 'Hard', [
                    ['Cylinder & Cuboid Surface/Volume', 'Solving capacity in litres and curved surface problems'],
                    ['Direct, Inverse Proportion & Graphs', 'x/y = k vs xy = k problems and Cartesian plotting'],
                ]],
        ],
        Physics: [
            ['Force, Pressure & Atmospheric Physics', 'Contact/non-contact forces, P = F/A, liquid depth pressure, barometer', 'Medium', [
                    ['Fluid & Atmospheric Pressure', 'Pascal principle basics and why dams widen at the base'],
                    ['Electrostatic, Magnetic & Gravity Forces', 'Vector effects of multiple forces acting on a body'],
                ]],
            ['Friction & Mechanics Optimization', 'Static, sliding, rolling friction, fluid drag, lubricants, streamlining', 'Medium', [
                    ['Why Rolling Friction < Sliding', 'Ball bearings and interlocking surface irregularities'],
                    ['Streamlined Bodies in Fluids', 'Minimizing air and water drag in vehicles and fish'],
                ]],
            ['Sound Waves, Pitch & Acoustics', 'Larynx vibration, frequency Hertz, amplitude decibels, ultrasound, ear drum', 'Medium', [
                    ['Amplitude vs Frequency Effects', 'Quantitative wave pitch and loudness perception'],
                    ['Human Ear & Noise Control', 'Cochlea nerve signals and acoustic shielding'],
                ]],
            ['Chemical Effects of Electric Current', 'Electrolytes, LED testers, water electrolysis, and copper electroplating', 'Hard', [
                    ['Ion Conduction in Electrolytes', 'Why distilled water insulates while salt solutions conduct'],
                    ['Electroplating Mechanisms', 'Anode dissolution and cathode metal deposition'],
                ]],
            ['Natural Phenomena: Lightning & Quakes', 'Electroscope charge detection, earthing, lightning arresters, Richter scale', 'Medium', [
                    ['Charging by Friction & Induction', 'Like charges repel; electroscope foil divergence'],
                    ['Fault Zones & Seismic Waves', 'Earthquake plate boundaries and structural safety'],
                ]],
            ['Light, Human Eye & Optical Instruments', 'Laws of reflection, multiple mirror images, eye lens accommodation, Braille', 'Hard', [
                    ['Multiple Reflections & Kaleidoscope', 'Formula (360/θ - 1) images between angled mirrors'],
                    ['Retina, Rods, Cones & Defects', 'Blind spot, near point 25 cm, myopia/hypermetropia'],
                ]],
        ],
        Chemistry: [
            ['Metals & Non-Metals Reactivity', 'Malleability, ductility, metal oxides basic vs acidic, displacement series', 'Hard', [
                    ['Physical & Chemical Metal Properties', 'Sodium/water reaction, iron rusting, green copper coating'],
                    ['Displacement Reactions & Alloys', 'Zinc displacing copper from CuSO4 and stainless steel'],
                ]],
            ['Combustion, Flame Zones & Fuels', 'Ignition temperature, complete/incomplete zones, calorific value, CO/SO2', 'Medium', [
                    ['Three Zones of Candle Flame', 'Luminous middle zone vs hottest blue outer zone'],
                    ['Fire Triangle & Extinguishers', 'Using CO2 and foam against electrical and oil fires'],
                ]],
            ['Coal, Petroleum & Refining', 'Carbonization of coal, fractional distillation products, petrochemicals', 'Medium', [
                    ['Fractional Distillation Fractions', 'LPG, petrol, kerosene, diesel, paraffin wax, bitumen'],
                    ['Coal Tar, Coke & Coal Gas', 'Industrial uses and transitioning to renewable energy'],
                ]],
            ['Synthetic Fibres, Plastics & Polymers', 'Rayon, nylon, acrylic, thermoplastics vs thermosets, polymerization', 'Easy', [
                    ['Thermoplastics vs Thermosetting', 'PVC/polythene remoulding vs Bakelite/melamine heat stability'],
                    ['Polymer Monomer Chains', 'Comparing natural cellulose and synthetic monomer links'],
                ]],
            ['Acids, Bases, Neutralization & pH', 'Mineral vs organic acids, weak/strong electrolytes, salt preparation', 'Medium', [
                    ['Strong vs Weak Acids & Alkalis', 'Reaction with active metals releasing hydrogen gas'],
                    ['Neutralization & Industrial Salts', 'Preparation of chlorides, sulphates, and nitrates'],
                ]],
            ['Air & Water Pollution Chemistry', 'Acid rain, greenhouse gases, eutrophication, potable water purification', 'Easy', [
                    ['Greenhouse Effect & Acid Rain', 'Nitrogen/sulphur oxides dissolving in rain clouds'],
                    ['Eutrophication & Ganga Action', 'Fertilizer runoff depleting dissolved aquatic oxygen'],
                ]],
        ],
        Biology: [
            ['Cell Structure & Organelles', 'Microscopy, prokaryotic vs eukaryotic cells, mitochondria, chloroplasts', 'Medium', [
                    ['Plant Cell vs Animal Cell', 'Cellulose wall, plastids, large central vacuole, nucleus'],
                    ['Prokaryotes & Cell Specialization', 'Bacteria cells vs nerve, muscle, and guard cells'],
                ]],
            ['Microorganisms: Friend & Foe', 'Bacteria, fungi, protozoa, viruses, nitrogen fixation, pasteurization', 'Medium', [
                    ['Useful Microbes & Vaccines', 'Lactobacillus curd, yeast fermentation, antibiotics, Jenner'],
                    ['Pathogens & Food Preservation', 'Preventing spoilage with salt, sugar, oil, and boiling'],
                ]],
            ['Crop Production & Soil Agronomy', 'Kharif/Rabi crops, ploughing, drip irrigation, manure vs NPK, grain silos', 'Easy', [
                    ['Modern Irrigation & Soil Prep', 'Sprinklers, drip lines, crop rotation with legumes'],
                    ['Weed Control & Animal Husbandry', 'Safe storage and protecting soil microorganisms'],
                ]],
            ['Conservation of Plants & Animals', 'Biosphere reserves, national parks, sanctuaries, endemic species, Red Data Book', 'Medium', [
                    ['Endemic & Endangered Species', 'Habitat loss, poaching impact, and Project Tiger'],
                    ['Reforestation & Migration', 'Preserving biodiversity corridors and paper recycling'],
                ]],
            ['Reproduction in Animals', 'Internal/external fertilization, oviparous/viviparous, metamorphosis, cloning', 'Medium', [
                    ['Fertilization to Embryo Growth', 'Zygote cleavage, foetus development, frog life cycle'],
                    ['Asexual Hydra & Amoeba Reproduction', 'Budding and binary fission compared with sexual fusion'],
                ]],
            ['Adolescence & Endocrine Hormones', 'Pituitary, thyroxine, insulin, adrenaline, sex chromosomes XX/XY', 'Medium', [
                    ['Endocrine Glands & Target Sites', 'Master pituitary secretions and metamorphic thyroxine'],
                    ['Balanced Diet & Adolescent Health', 'Iron-rich nutrition, physical exercise, and hygiene'],
                ]],
        ],
        'Computer Science': [
            ['Operating Systems & Networking Topologies', 'PAN, LAN, MAN, WAN, star/bus/mesh topologies, routers, TCP/IP basics', 'Medium', [
                    ['Network Hardware & Topologies', 'Modems, switches, routers, and fault tolerance comparison'],
                    ['Protocols: HTTP, HTTPS, FTP', 'How packets travel reliably between clients and servers'],
                ]],
            ['Number Systems & Boolean Logic Gates', 'Binary subtraction, 1s/2s complement, AND, OR, NOT, NAND truth tables', 'Hard', [
                    ['Logic Gate Truth Tables', 'Evaluating compound boolean expressions accurately'],
                    ['Binary-Hexadecimal Interconversion', 'Bridging low-level memory dumps and bytes'],
                ]],
            ['Algorithms, Flowcharts & Loops', 'Dry-running for/while loops, accumulators, counters, prime number checks', 'Medium', [
                    ['Tracing Iterative Loops', 'Building trace tables for factorial and sum algorithms'],
                    ['Conditional Nesting & Edge Cases', 'Handling boundary inputs without infinite loops'],
                ]],
            ['Python / Java Programming Core', 'Variables, strings, lists/arrays, user-defined functions, and iteration', 'Medium', [
                    ['Control Flow & Loops', 'For/while iteration, break, continue, and counters'],
                    ['Lists, Indexing & String Slices', 'Traversing collections and formatting strings cleanly'],
                ]],
            ['Databases & Structured Data Tables', 'Primary keys, records, fields, MS Access/SQLite tables, basic SELECT queries', 'Medium', [
                    ['Primary Key & Data Types', 'Preventing duplicate records with normalized schemas'],
                    ['Filtering Records with Conditions', 'SELECT, WHERE, ORDER BY sorting logic'],
                ]],
            ['Web Design (HTML5/CSS) & AI Ethics', 'Semantic HTML, CSS selectors, algorithmic bias, deepfakes, cyber laws', 'Easy', [
                    ['CSS Styling & Page Layout', 'Classes, IDs, margins, padding, and responsive media'],
                    ['Ethical AI & Digital Safety', 'Data privacy, strong passwords, and verifying AI outputs'],
                ]],
        ],
        'Social Science': [
            ['East India Company & 1857 Revolt', 'Battle of Plassey/Buxar, Subsidiary Alliance, Doctrine of Lapse, 1857 uprising', 'Medium', [
                    ['Colonial Trade to Territory', 'Mercantile monopoly, Mysore/Maratha wars, annexation'],
                    ['The Great Uprising of 1857', 'Barrackpore, Meerut, Rani Lakshmibai, Kunwar Singh, 1858 Act'],
                ]],
            ['Colonial Economy & Social Reformers', 'Permanent Settlement, Indigo Revolt, Raja Ram Mohan Roy, Jyotirao Phule', 'Medium', [
                    ['Agrarian Policies & Tribal Revolts', 'Santhal and Birsa Munda movements against forest laws'],
                    ['19th-Century Reform Movements', 'Widow remarriage, women education, and anti-caste struggles'],
                ]],
            ['Indian Freedom Movement (1885–1947)', 'INC founding, Swadeshi, Gandhi Satyagrahas, INA, Quit India, Independence', 'Hard', [
                    ['Gandhian Mass Struggles', 'Champaran, Non-Cooperation, Dandi March, Quit India'],
                    ['Revolutionaries & Subhas Chandra Bose', 'Bhagat Singh, Azad Hind Fauj, and Cabinet Mission'],
                ]],
            ['Natural Resources, Soils & Agriculture', 'Land/water/soil conservation, wheat/rice/cotton crops, green revolution', 'Medium', [
                    ['Soil Conservation Techniques', 'Contour ploughing, shelter belts, mulching, and dams'],
                    ['Subsistence vs Commercial Farming', 'Geographical needs of rice, wheat, jute, tea, coffee'],
                ]],
            ['Minerals, Industries & Human Resource', 'Ferrous/non-ferrous ores, iron-steel/IT hubs, population pyramids', 'Medium', [
                    ['Industrial Location Factors', 'Jamshedpur steel vs Bengaluru IT ecosystem comparisons'],
                    ['Population Composition & Literacy', 'Age-sex pyramids, density patterns, and skill development'],
                ]],
            ['Indian Constitution, Secularism & Judiciary', 'Fundamental Rights, Parliament, Supreme Court, FIR & public prosecutor', 'Medium', [
                    ['Separation of Powers & Rights', 'Six Fundamental Rights and Constitutional Remedies'],
                    ['Independent Judiciary System', 'High Courts, Supreme Court, PIL, and fair trial'],
                ]],
        ],
        English: [
            ['Tense Sequence, Conditionals & Modals', 'Zero/first/second conditionals, past perfect progressive, wish clauses', 'Medium', [
                    ['Conditional Clause Types 0, 1 & 2', 'Expressing facts, probable futures, and hypotheticals'],
                    ['Perfect Progressive Tenses', 'Combining had been + -ing with time markers'],
                ]],
            ['Active/Passive & Reported Speech Synthesis', 'Complex passive constructions, wh-questions, optative/imperative speech', 'Hard', [
                    ['Double-Object & Modals Passive', 'Handling verbs with indirect objects and prepositions'],
                    ['Multi-Clause Direct-Indirect Speech', 'Transforming dialogues into cohesive narrative prose'],
                ]],
            ['Clauses, Finite & Non-Finite Verbs', 'Infinitives, gerunds, participles, noun/adjective/adverbial clauses', 'Hard', [
                    ['Gerunds vs Present Participles', 'Distinguishing verbal nouns from verbal adjectives'],
                    ['Noun, Relative & Adverb Clauses', 'Correctly punctuating restrictive and non-restrictive clauses'],
                ]],
            ['Analytical Reading & Vocabulary Craft', 'Inference, tone evaluation, collocations, phrasal verbs, analogies', 'Medium', [
                    ['Inference & Critical Passage Analysis', 'Identifying subtle bias, irony, and supporting evidence'],
                    ['Phrasal Verbs & Word Power', 'Using turn, bring, carry, and look phrasal families'],
                ]],
            ['Formal Reports, Notices & Editorial Letters', 'Letter to editor, newspaper reports, formal emails, notice boards', 'Easy', [
                    ['Letter to Editor Architecture', 'Framing civic issues persuasively with clear solutions'],
                    ['Journalistic Report Writing', 'Headline, byline, inverted-pyramid lead, factual tone'],
                ]],
            ['Poetry, Prose Appreciation & Figures', 'Metaphor, oxymoron, irony, alliteration, symbolism, narrative theme', 'Easy', [
                    ['Rhetorical & Poetic Devices', 'Spotting metaphor, assonance, alliteration, and refrain'],
                    ['Character Arc & Theme Essay', 'Supporting thematic interpretations with textual proof'],
                ]],
        ],
    },
    9: {
        Mathematics: [
            ['Number Systems & Rationalisation', 'Irrational numbers, real number decimal expansions, surd rationalisation', 'Medium', [
                    ['Surds & Denominator Rationalisation', 'Simplifying 1/(a+sqrt(b)) and laws of fractional exponents'],
                    ['Terminating vs Recurring Decimals', 'Expressing p/q forms accurately on the real line'],
                ]],
            ['Polynomials & Remainder/Factor Theorems', 'Zeros of polynomials, remainder/factor theorems, cubic identities', 'Hard', [
                    ['Factor & Remainder Theorems', 'Finding p(a) remainders and linear factors of cubics'],
                    ['Algebraic Identities Mastery', 'Applying x³+y³+z³-3xyz and (x+y+z)²'],
                ]],
            ['Linear Equations & Coordinate Geometry', 'Cartesian quadrants, plotting ax+by+c=0, infinite linear solutions', 'Medium', [
                    ['Cartesian Plane & Reflections', 'Abscissa, ordinate, and quadrant sign conventions'],
                    ['Graphing Two-Variable Lines', 'Finding integer solutions and axis intercepts'],
                ]],
            ['Lines, Angles, Euclid & Triangles', 'Euclid axioms, triangle congruence (SAS, ASA, SSS, RHS), inequalities', 'Hard', [
                    ['Congruence Proofs & Isosceles Theorems', 'Angles opposite equal sides and triangle inequality'],
                    ['Parallel Lines & Angle Chasing', 'Multi-step geometric proofs with exterior angle sum'],
                ]],
            ['Quadrilaterals, Circles & Heron Formula', 'Mid-point theorem, cyclic quadrilaterals, chord/arc angle theorems, Heron', 'Hard', [
                    ['Circle Chord & Cyclic Quad Proofs', 'Angle at centre = 2x circumference angle, opposite angles 180°'],
                    ['Mid-Point Theorem & Heron Area', 'Computing scalene triangle areas from semi-perimeter s'],
                ]],
            ['Surface Areas, Volumes & Statistics', 'Right circular cones, spheres, hemispheres, histograms, frequency polygons', 'Hard', [
                    ['Cones, Spheres & Hemispheres', 'Slant height l = sqrt(r²+h²), TSA, CSA, and volume'],
                    ['Grouped Data Bar & Histograms', 'Adjusting uneven class intervals for histogram heights'],
                ]],
        ],
        Physics: [
            ['Motion, Velocity & Kinematic Graphs', 'Distance vs displacement, uniform acceleration, 3 equations of motion', 'Medium', [
                    ['Deriving Equations of Motion', 'v = u+at, s = ut+½at², v²-u² = 2as graphs and numericals'],
                    ['Uniform Circular Motion', 'Tangential velocity v = 2πr/T and centripetal direction'],
                ]],
            ['Force & Newton Laws of Motion', 'Inertia, momentum p = mv, F = ma, impulse, momentum conservation', 'Hard', [
                    ['Newton Second Law & Momentum', 'Rate of change of momentum and recoil velocity problems'],
                    ['Action-Reaction & Impulse', 'Force-time area and collision conservation proofs'],
                ]],
            ['Gravitation, Free Fall & Flotation', 'Universal law F = Gm1m2/r², acceleration g, weight vs mass, Archimedes', 'Hard', [
                    ['Free Fall & Mass-Weight Contrast', 'Moon g/6 weight comparison and height variation'],
                    ['Buoyancy & Relative Density', 'Upthrust, submerged volume, and Archimedes principle'],
                ]],
            ['Work, Energy & Power Conservation', 'Positive/negative/zero work, KE = ½mv², PE = mgh, kWh energy billing', 'Hard', [
                    ['Work-Energy Theorem & Transformation', 'Interconversion of gravitational PE and kinetic energy'],
                    ['Mechanical Power & Commercial Units', 'Converting 1 kWh = 3.6×10⁶ J and calculating power'],
                ]],
            ['Sound Propagation, Echo & Sonar', 'Longitudinal compressions, v = fλ, reverberation, ultrasound SONAR', 'Medium', [
                    ['Wave Equation & Speed of Sound', 'Frequency, wavelength, period, and medium temperature'],
                    ['SONAR Depth & Medical Ultrasound', 'Using d = vt/2 for ocean depth and echolocation'],
                ]],
            ['Fluid Thrust, Pressure & Heat Foundations', 'Pascal transmission basics, hydraulic lift concepts, and thermal expansion', 'Medium', [
                    ['Thrust vs Pressure in Fluids', 'Calculating buoyant pressure at different liquid depths'],
                    ['Specific Heat & Thermal Concepts', 'Anomalous expansion of water protecting aquatic life'],
                ]],
        ],
        Chemistry: [
            ['Matter in Our Surroundings', 'Particle kinetic energy, latent heat of fusion/vaporization, evaporation cooling', 'Easy', [
                    ['Sublimation & Latent Heat Curves', 'Temperature plateaus during phase changes and dry ice'],
                    ['Factors Speeding Evaporation', 'Surface area, humidity, wind, and cooling by sweating'],
                ]],
            ['Is Matter Around Us Pure?', 'Solutions, colloids, Tyndall effect, chromatography, fractional distillation', 'Medium', [
                    ['True Solutions, Colloids & Suspensions', 'Particle size, Brownian motion, and Tyndall scattering'],
                    ['Chromatography & Crystallization', 'Separating ink dyes, immiscible liquids, and miscible alcohols'],
                ]],
            ['Atoms, Molecules & Mole Concept', 'Law of conservation/definite proportions, Dalton, molar mass, Avogadro', 'Hard', [
                    ['Chemical Formulae & Formula Mass', 'Writing polyatomic ionic formulae and molecular weights'],
                    ['Avogadro Mole Conversions', 'Converting mass, moles, and 6.022×10²³ particles'],
                ]],
            ['Structure of the Atom', 'Cathode rays, Rutherford gold foil, Bohr shells (2n²), isotopes/isobars', 'Hard', [
                    ['Bohr Orbit Shells & Valency', 'Electronic configurations 2,8,8,2 and valence electrons'],
                    ['Isotopes, Isobars & Average Mass', 'Fractional atomic masses (Cl 35.5 u) and isotope medical uses'],
                ]],
            ['Language of Chemistry & Balancing', 'Chemical equations, variable valencies, radical ions, stoichiometry', 'Medium', [
                    ['Balancing Chemical Equations', 'Atom conservation across reactants and products'],
                    ['Radicals & Oxidation States', 'Naming sulphites, sulphates, nitrates, and phosphates'],
                ]],
            ['Gas Laws, Water & Atmospheric Chemistry', 'Boyle/Charles concepts, Kelvin scale, dissolved gases, acid rain reactions', 'Medium', [
                    ['Kelvin Scale & Pressure-Volume', 'T(K) = °C + 273 and inverse PV gas behaviour'],
                    ['Hard Water & Green Chemistry', 'Temporary vs permanent hardness removal reactions'],
                ]],
        ],
        Biology: [
            ['Fundamental Unit of Life: The Cell', 'Plasma membrane osmosis, ER, Golgi, lysosomes, mitochondria, plastids', 'Medium', [
                    ['Osmosis: Hypo/Iso/Hypertonic', 'Plasmolysis in plant cells vs RBC bursting'],
                    ['Organelles & Mitosis vs Meiosis', 'Double-membrane energy organelles and cell division'],
                ]],
            ['Plant & Animal Tissues', 'Meristematic, parenchyma/sclerenchyma, xylem/phloem, epithelial/nervous', 'Medium', [
                    ['Plant Permanent & Vascular Tissues', 'Collenchyma flexibility, lignin strength, sieve tubes'],
                    ['Animal Epithelial, Connective & Muscle', 'Striated, smooth, cardiac, cartilage, bone, blood'],
                ]],
            ['Five-Kingdom Classification & Diversity', 'Whittaker Kingdoms, Bryophyta/Pteridophyta, Chordata classes, binomial names', 'Medium', [
                    ['Plantae Divisions Comparison', 'Thallophyta, bryophytes, ferns, gymnosperms, angiosperms'],
                    ['Animal Phyla & Vertebrates', 'Arthropoda, Mollusca, Pisces to Mammalia traits'],
                ]],
            ['Why Do We Fall Ill? Immunity & Health', 'Acute vs chronic diseases, pathogens, antibiotics vs antivirals, vaccines', 'Easy', [
                    ['Pathogen Classes & Organ Specificity', 'Why antibiotics fail against viruses and how vaccines prime memory'],
                    ['Public Sanitation & Hygiene Vectors', 'Controlling malaria, dengue, tuberculosis, and hepatitis'],
                ]],
            ['Natural Resources & Biogeochemical Cycles', 'Water, nitrogen, carbon, oxygen cycles, soil humus, ozone depletion', 'Medium', [
                    ['Nitrogen & Carbon Cycle Steps', 'Nitrification, denitrification, lightning, and fossil fuels'],
                    ['Soil Formation & Air Currents', 'Lichen rock weathering and greenhouse equilibrium'],
                ]],
            ['Improvement in Food Resources', 'Hybridization, GM crops, macronutrients/micronutrients, apiculture, fisheries', 'Easy', [
                    ['Crop Yield & Organic Manuring', 'Mixed cropping, intercropping, biological pest checks'],
                    ['Dairy, Poultry & Aquaculture', 'Composite fish culture and selective breeding care'],
                ]],
        ],
        'Computer Science': [
            ['Computer Architecture & OS Internals', 'CPU fetch-decode-execute, cache memory, BIOS, virtual memory, OS kernels', 'Medium', [
                    ['Memory Hierarchy & Cache', 'Registers, L1/L2 cache, RAM, and SSD access latencies'],
                    ['Process & File Scheduling', 'How kernels allocate CPU time slices to apps'],
                ]],
            ['Number Representation & Boolean Laws', 'Two complement arithmetic, Unicode UTF-8, De Morgan Boolean identities', 'Hard', [
                    ['Unicode vs ASCII Encoding', 'Supporting global scripts with UTF-8 variable bytes'],
                    ['Boolean Identities & Gates', 'Simplifying expressions using associative and De Morgan laws'],
                ]],
            ['Programming Control Structures & Loops', 'Nested loops, pattern tracing, mathematical series, break/continue', 'Medium', [
                    ['Modular Functions & Parameters', 'Variable scope, return values, and reusable helpers'],
                    ['Algorithmic Number Problems', 'Primes, Fibonacci, palindromes, and GCD loops'],
                ]],
            ['Strings, Arrays & Collection Processing', 'Indexing, slicing, linear search, frequency counting, array traversal', 'Medium', [
                    ['Linear Search & Min/Max Scans', 'Computing running totals, averages, and searching arrays'],
                    ['String Character Analysis', 'Counting vowels, reversing strings, palindrome checks'],
                ]],
            ['Networking, Web & Cyber Law Ethics', 'IP addressing basics, DNS resolution, encryption, plagiarism, privacy', 'Easy', [
                    ['How DNS & HTTPS Protect Traffic', 'Public key certificates and domain name resolution'],
                    ['Digital Footprint & Cyber Crime', 'Combating identity theft, spoofing, and copyright abuse'],
                ]],
            ['Relational Data & Spreadsheets Automation', 'Structured queries, pivot tables, validation rules, data integrity', 'Easy', [
                    ['Database Integrity & Validation', 'Constraints preventing invalid or duplicate entries'],
                    ['Conditional Analytics', 'Using multi-criteria lookups and summary aggregations'],
                ]],
        ],
        'Social Science': [
            ['French Revolution & Rise of Democracy', 'Estates General, Bastille 1789, Declaration of Rights, Reign of Terror', 'Medium', [
                    ['Causes of 1789 Revolution', 'Tax burden on Third Estate, subsistence crisis, philosophers'],
                    ['Abolition of Monarchy & Legacy', 'Jacobin republic, Napoleon code, and global democratic ideals'],
                ]],
            ['Russian Revolution & Rise of Nazism', '1917 Bolshevik Revolution, USSR collectivization, Weimar Crisis, Hitler', 'Hard', [
                    ['1917 February & October Revolutions', 'Lenin April Theses, Soviets, and Stalin Five-Year Plans'],
                    ['Treaty of Versailles to World War II', 'Weimar hyperinflation, Nazi propaganda, Holocaust lessons'],
                ]],
            ['India: Size, Physical Features & Drainage', '82°30′E meridian, Himalayas, Northern Plains, Peninsular rivers vs Himalayan', 'Medium', [
                    ['Himalayan Ranges & Deccan Plateau', 'Himadri, Himachal, Shiwalik, and Western/Eastern Ghats'],
                    ['Indus, Ganga & Brahmaputra Basins', 'Perennial snow-fed vs seasonal peninsular rivers'],
                ]],
            ['Climate, Monsoon & Natural Vegetation', 'ITCZ, El Nino, advancing/retreating monsoon, biomes, wildlife protection', 'Hard', [
                    ['Mechanisms of Indian Monsoon', 'Differential heating, jet streams, Western Disturbances'],
                    ['Tropical Evergreen to Alpine Flora', 'Rainfall thresholds shaping five vegetation belts'],
                ]],
            ['Constitutional Design & Electoral Politics', 'Constituent Assembly, Preamble ideals, Lok Sabha constituencies, ECI', 'Medium', [
                    ['Framing of the Indian Constitution', 'Preamble terms: Sovereign, Socialist, Secular, Democratic'],
                    ['Free & Fair Elections (ECI)', 'Voters list, Model Code of Conduct, reserved seats'],
                ]],
            ['Poverty, Food Security & Human Capital', 'Education/health investments, poverty line, PDS, MSP, buffer stocks', 'Medium', [
                    ['People as Resource & Unemployment', 'Seasonal vs disguised unemployment and skill education'],
                    ['Buffer Stock & Rationing Systems', 'Role of FCI, Minimum Support Price, and Antyodaya'],
                ]],
        ],
        English: [
            ['Integrated Determiners, Modals & Tenses', 'Gap-filling, verb tense consistency across narrative timeframes', 'Medium', [
                    ['Narrative & Perfect Tense Shifts', 'Coordinating past simple with past perfect clauses'],
                    ['Advanced Modals & Determiners', 'Must have, should have, each/every, either/neither'],
                ]],
            ['Voice & Reported Speech Accuracy', 'Editing reported conversations, news headlines, and passive lab reports', 'Hard', [
                    ['Tense Consistency in Narration', 'Handling universal truths and conditional reporting'],
                    ['Impersonal Passive Style', 'Formal academic writing without personal pronouns'],
                ]],
            ['Editing, Omission & Sentence Reordering', 'Syntactic rearrangement, subject-verb agreement with collective/prepositional phrases', 'Medium', [
                    ['Spotting Subtle Agreement Traps', 'Each of the, along with, neither-nor verb rules'],
                    ['Rearranging Jumbled Clauses', 'Restoring logical sequence and cohesive connectors'],
                ]],
            ['Critical Reading & Discursive Passages', 'Distinguishing claims, counterarguments, statistics, and tone shifts', 'Medium', [
                    ['Evaluating Argument Evidence', 'Detecting implied assumptions in editorials'],
                    ['Case-Based Data Passages', 'Interpreting infographic data paired with prose'],
                ]],
            ['Descriptive Paragraphs & Story Craft', 'Character/place vividness, plot twist, pacing, and diary reflection', 'Easy', [
                    ['Show-Don\'t-Tell Sensory Writing', 'Building atmosphere, tension, and satisfying endings'],
                    ['Reflective Diary & Event Description', 'First-person voice with emotional precision'],
                ]],
            ['Poetic Devices & Literary Appreciation', 'Enjambment, refrain, extended metaphor, symbolism, dramatic irony', 'Medium', [
                    ['Analyzing Enjambment & Caesura', 'How line breaks alter emphasis and pacing in verse'],
                    ['Prose Theme & Character Sketch', 'Tracing moral growth with textual quotations'],
                ]],
        ],
    },
    10: {
        Mathematics: [
            ['Real Numbers & Fundamental Theorem', 'Fundamental Theorem of Arithmetic, HCF*LCM=ab, irrationality proofs', 'Medium', [
                    ['Prime Factorization & HCF/LCM', 'Unique prime decomposition and irrationality proofs of √2, √3'],
                    ['Terminating Decimal Criterion', 'Checking 2^m × 5^n denominator factor rules'],
                ]],
            ['Polynomials & Pair of Linear Equations', 'Quadratic zeros sum/product, consistent/parallel/coincident linear systems', 'Medium', [
                    ['Coefficients & Roots Relations', 'α + β = -b/a and αβ = c/a polynomial synthesis'],
                    ['Linear System Consistency Ratios', 'a1/a2 vs b1/b2 vs c1/c2 and algebraic elimination'],
                ]],
            ['Quadratic Equations & Arithmetic Progressions', 'Quadratic formula discriminant D = b²-4ac, AP nth term & finite sums', 'Hard', [
                    ['Discriminant & Nature of Roots', 'Real distinct, equal, and no-real roots word models'],
                    ['AP nth Term & Partial Sums', 'Applying aₙ = a+(n-1)d and Sₙ = n/2(a + l)'],
                ]],
            ['Triangles Similarity & Circle Tangents', 'Thales BPT proof, AAA/SAS similarity, equal tangent lengths from external point', 'Hard', [
                    ['Basic Proportionality Theorem', 'Proving DE || BC ratios and area similarity theorems'],
                    ['Tangent-Radius Perpendicularity', 'Two-tangent congruence and cyclic geometry applications'],
                ]],
            ['Trigonometry & Heights and Distances', 'Pythagorean trig identities, standard angles, elevation/depression triangles', 'Hard', [
                    ['Proving Trigonometric Identities', 'sin²θ+cos²θ=1, 1+tan²θ=sec²θ, 1+cot²θ=cosec²θ'],
                    ['Angles of Elevation & Depression', 'Two-triangle shadow, tower, and lighthouse problems'],
                ]],
            ['Coordinate Geometry, Mensuration & Probability', 'Distance/section/midpoint formulas, sector/segment areas, classical P(E)', 'Hard', [
                    ['Distance, Section & Areas', 'Sector (θ/360)πr² and combined cone-cylinder-hemisphere'],
                    ['Grouped Mean, Median, Mode & Probability', 'Modal class, ogive/cumulative frequency, dice & card odds'],
                ]],
        ],
        Physics: [
            ['Light: Reflection & Spherical Mirrors', 'Concave/convex ray diagrams, 1/f = 1/v + 1/u mirror formula, magnification', 'Hard', [
                    ['Cartesian Sign Convention & Ray Rules', 'Focus, pole, centre of curvature, and image nature'],
                    ['Mirror Formula & Magnification Numericals', 'Solving m = -v/u = h\'/h accurately'],
                ]],
            ['Refraction, Spherical Lenses & Power', 'Snell law, refractive index, lens formula 1/f = 1/v - 1/u, dioptre power', 'Hard', [
                    ['Refractive Index & Glass Slab Shift', 'n = c/v, lateral shift, and total internal reflection'],
                    ['Lens Formula & Dioptre Power', 'Combining lenses P = P1 + P2 and focal sign rules'],
                ]],
            ['Human Eye, Dispersion & Scattering', 'Accommodation, myopia/hypermetropia lenses, prism deviation, Tyndall blue sky', 'Medium', [
                    ['Eye Defects & Corrective Lenses', 'Calculating far/near-point focal powers cleanly'],
                    ['Prism Spectrum & Atmospheric Optics', 'Twinkling stars, sunrise shift, red danger lights'],
                ]],
            ['Electricity, Circuits & Joule Heating', 'Ohm law V = IR, resistivity, series/parallel Req, electric power P = VI', 'Hard', [
                    ['Equivalent Resistance Networks', 'Series R1+R2 vs parallel 1/R1+1/R2 current division'],
                    ['Joule Heating & Energy Cost', 'H = I²Rt, fuse rating, tungsten bulb, kWh billing'],
                ]],
            ['Magnetic Effects & Electromagnetism', 'Field lines, straight/solenoid fields, Fleming left-hand rule, domestic AC', 'Hard', [
                    ['Force on Current & Fleming Left Rule', 'Magnetic field strength around solenoid and motor force'],
                    ['Domestic AC Circuits & Earthing', 'Live/neutral/earth wires, short circuit, MCB protection'],
                ]],
            ['Thermal Physics, Nuclear & Energy Systems', 'Calorimetry heat balance, latent heat, solar/hydro/nuclear energy principles', 'Medium', [
                    ['Energy Conversion & Conservation', 'Solar cells, nuclear fission/fusion contrast, efficiency'],
                    ['Calorimetry & Phase Latent Heat', 'Q = mcΔT mixing calculations and thermal safety'],
                ]],
        ],
        Chemistry: [
            ['Chemical Reactions & Equations', 'Balancing redox, thermal/photolytic decomposition, displacement, rancidity', 'Medium', [
                    ['Balancing & Five Reaction Classes', 'Combination, decomposition, double displacement precipitates'],
                    ['Oxidation-Reduction & Corrosion', 'Identifying oxidizing/reducing agents and preventing rancidity'],
                ]],
            ['Acids, Bases, pH Scale & Industrial Salts', 'Ionization H3O+, universal pH indicator, chlor-alkali, POP, baking/washing soda', 'Medium', [
                    ['pH Scale & Biological Buffering', 'Tooth decay pH < 5.5, soil neutrality, strong vs weak acids'],
                    ['Chlor-Alkali & Five Common Salts', 'Preparation and uses of NaHCO3, Na2CO3·10H2O, CaOCl2'],
                ]],
            ['Metals, Non-Metals & Metallurgy', 'Ionic lattice, ore roasting vs calcination, electrolytic refining, thermite', 'Hard', [
                    ['Ionic Bonding & Electron Dot Models', 'Formation of NaCl, MgCl2 and high melting points'],
                    ['Extraction Across Reactivity Series', 'Roasting ZnS vs calcining ZnCO3 and refining copper'],
                ]],
            ['Carbon & Its Compounds', 'Catenation, homologous series, IUPAC nomenclature, esterification, soap micelles', 'Hard', [
                    ['Functional Groups & IUPAC Naming', 'Haloalkanes, alcohols, aldehydes, ketones, carboxylic acids'],
                    ['Ethanol, Ethanoic Acid & Saponification', 'Ester sweet smell, micelles cleaning action, scum formation'],
                ]],
            ['Periodic Classification & Trends', 'Modern periodic law, valency, atomic radius, ionization & metallic trends', 'Medium', [
                    ['Period & Group Property Gradients', 'Why atomic size drops across periods and rises down groups'],
                    ['Electronegativity & Reactivity', 'Comparing alkali metals and halogens across groups'],
                ]],
            ['Mole Stoichiometry & Analytical Chemistry', 'Avogadro volume 22.4 L at STP, empirical formula, cation flame/NaOH precipitate tests', 'Hard', [
                    ['Empirical Formula & Percentage Comp', 'Stoichiometric mass-mass and gas volume ratios'],
                    ['Qualitative Ion Identification', 'Distinctive Cu²⁺, Fe²⁺, Fe³⁺, Zn²⁺, Pb²⁺ precipitates'],
                ]],
        ],
        Biology: [
            ['Life Processes: Nutrition & Respiration', 'Autotrophic light/dark reactions, human enzymes, aerobic/anaerobic ATP', 'Medium', [
                    ['Chlorophyll & Stomata Experiments', 'Testing starch and CO2 dependence in variegated leaves'],
                    ['Alveoli & Cellular Respiration', 'Pyruvate breakdown paths and lung residual volume'],
                ]],
            ['Life Processes: Circulation & Excretion', 'Double circulation four chambers, xylem/phloem transport, nephron filtration', 'Hard', [
                    ['Heart Valves & Double Circulation', 'Preventing oxygenated-deoxygenated mixing in mammals'],
                    ['Nephron Ultrafiltration & Dialysis', 'Selective reabsorption of glucose, salts, and water'],
                ]],
            ['Control & Coordination', 'Neuron synapse, reflex arc, fore/mid/hindbrain, auxin/gibberellin, endocrine glands', 'Medium', [
                    ['Central Nervous System & Reflex', 'Sensory, relay, motor neuron pathways and cerebellum balance'],
                    ['Plant Tropisms & Animal Hormones', 'Phototropism auxin gradient, insulin, adrenaline, thyroxine'],
                ]],
            ['How Do Organisms Reproduce?', 'Fission, regeneration, tissue culture, flower double fertilization, human health', 'Medium', [
                    ['Asexual Modes & Vegetative Cloning', 'Plasmodium multiple fission, Planaria, Bryophyllum buds'],
                    ['Pollination, Placenta & Reproductive Care', 'Ovule-to-seed growth, menstrual cycle, contraception methods'],
                ]],
            ['Heredity & Evolutionary Mechanisms', 'Mendel monohybrid 3:1 & dihybrid 9:3:3:1 laws, XX/XY sex determination', 'Hard', [
                    ['Mendel Dominant & Independent Laws', 'Solving Punnett squares for tall/dwarf and round/wrinkled'],
                    ['Traits, DNA Variations & Sex Chromosomes', 'Why father chromosomes determine child XX or XY sex'],
                ]],
            ['Our Environment & Resource Stewardship', 'Food webs, Lindeman 10% energy rule, biomagnification, ozone CFC reactions', 'Easy', [
                    ['Trophic Pyramid & 10% Law', 'Why food chains rarely exceed 3–4 trophic levels'],
                    ['Biomagnification & Ozone Layer', 'DDT toxin concentration and UV ozone breakdown'],
                ]],
        ],
        'Computer Science': [
            ['Functions, Parameters & Modular Design', 'Scope rules, default arguments, return tuples, recursion basics', 'Medium', [
                    ['Local vs Global Scope & Arguments', 'Designing pure reusable functions and docstrings'],
                    ['Recursive Thinking Basics', 'Base case and recursive step for factorial/Fibonacci'],
                ]],
            ['Strings, Lists/Arrays & Sorting', 'Binary search, bubble/selection sort, 2D lists/matrices, dictionaries', 'Hard', [
                    ['Searching & Sorting Algorithms', 'Tracing bubble sort swaps and binary search halving'],
                    ['Dictionaries & Nested Data', 'Frequency histograms and nested lookup records'],
                ]],
            ['SQL Relational Databases & Queries', 'CREATE TABLE, constraints, SELECT, WHERE, DISTINCT, ORDER BY, GROUP BY', 'Hard', [
                    ['Filtering & Pattern Queries', 'LIKE, IN, BETWEEN, IS NULL, and multi-column sorting'],
                    ['Aggregates & Keys', 'COUNT, SUM, AVG, primary vs foreign keys'],
                ]],
            ['Computer Networks & Internet Protocols', 'HTTP/HTTPS, TCP/IP vs UDP, DNS, SMTP, switches, routers, topologies', 'Medium', [
                    ['Client-Server & Packet Routing', 'How browsers resolve DNS, open TLS sockets, fetch HTML'],
                    ['LAN Media & Wireless Protocols', 'Optical fibre, twisted pair, Wi-Fi vs cellular basics'],
                ]],
            ['HTML5 Forms, Tables & CSS Styling', 'Input types, semantic layout, box model, flexbox basics, responsive design', 'Easy', [
                    ['Semantic Forms & Attributes', 'Radio, checkbox, select, placeholder, and validation'],
                    ['CSS Box Model & Selectors', 'Margin, border, padding, pseudo-classes, hierarchy'],
                ]],
            ['Cyber Security, Privacy & Open Source', 'Phishing, HTTPS certificates, MIT/GPL licenses, IPR, cyber hygiene', 'Easy', [
                    ['Cryptographic Authentication & Threats', 'Detecting XSS/phishing and securing authentication flows'],
                    ['Intellectual Property & OSS', 'Copyright, patents, Creative Commons, and FOSS ethics'],
                ]],
        ],
        'Social Science': [
            ['Rise of Nationalism in Europe', 'French Revolution, Giuseppe Mazzini, unification of Germany & Italy, Balkans', 'Medium', [
                    ['Liberal Nationalism & 1848 Revolutions', 'Frankfurt Parliament, Zollverein tariff union, Romanticism'],
                    ['Bismarck, Cavour & Garibaldi', 'Blood-and-iron Prussia and Italian unification phases'],
                ]],
            ['Nationalism in India (1915–1934)', 'Rowlatt Act, Khilafat, Non-Cooperation, Salt March, Poona Pact, symbols', 'Hard', [
                    ['Non-Cooperation Across Regions', 'Awadh peasants, Gudem rebels, plantation workers swaraj'],
                    ['Civil Disobedience & Collective Belonging', 'Dandi Salt Satyagraha, Gandhi-Irwin Pact, Bharat Mata'],
                ]],
            ['Global World & Print Culture Revolution', 'Silk Routes, Bretton Woods, Gutenberg press, print & social reform in India', 'Medium', [
                    ['Industrialization & Global Trade', 'Indentured labour, Great Depression 1929 impact'],
                    ['Vernacular Press & Public Debate', 'Print fueling literacy, social reform, and nationalism'],
                ]],
            ['Resources, Agriculture & Mineral Geography', 'Alluvial/black soils, Cropping patterns, energy minerals, industrial belts', 'Medium', [
                    ['Resource Planning & Land Degradation', 'Rio Agenda 21, black cotton soil, irrigation conservation'],
                    ['Coal, Petroleum & Renewable Belts', 'Chota Nagpur ores vs solar/wind expansion'],
                ]],
            ['Power Sharing, Federalism & Parties', 'Belgium/Sri Lanka cases, Union/State/Concurrent lists, national vs regional parties', 'Medium', [
                    ['Three-Tier Constitutional Federalism', '73rd/74th Amendments and linguistic state strength'],
                    ['Coalitions & Democratic Outcomes', 'Accountability, transparency, and multi-party reform'],
                ]],
            ['Development, Money, Credit & Globalization', 'HDI indicators, formal/informal credit, RBI SHGs, MNC supply chains, WTO', 'Medium', [
                    ['RBI Monetary Oversight & SHGs', 'Collateral requirements, debt traps, Self-Help Groups'],
                    ['MNCs, Fair Trade & Consumer Rights', 'SEZs, COPRA protections, and sustainable growth'],
                ]],
        ],
        English: [
            ['Determiners, Tenses & Modals Precision', 'Perfect aspect nuances, modal deduction, editing & omission diagnostics', 'Medium', [
                    ['Aspect & Sequence Accuracy', 'Past simple vs present perfect vs past perfect continuity'],
                    ['Deduction & Obligation Modals', 'Need not, ought to, must have, and conditional clauses'],
                ]],
            ['Reported Speech & Complex Synthesis', 'Board-style conversation reporting, passive reporting, participle clauses', 'Hard', [
                    ['Dialogue-to-Prose Narration', 'Shifting tenses, demonstratives, and polite requests'],
                    ['Synthesizing Compound-Complex Sentences', 'Replacing choppy clauses cleanly with subordinators'],
                ]],
            ['Critical Reading & Analytical Discursive Texts', 'Main-claim inference, tone contrast, data-case passage interpretation', 'Medium', [
                    ['Claim, Evidence & Bias Checks', 'Locating implied author stances in unseen editorials'],
                    ['Case-Study Graph Comprehension', 'Linking percentage trends directly to passage reasoning'],
                ]],
            ['Formal Letters & Analytical Paragraphs', 'Enquiry, order placement, complaint letters, chart-driven analytical essays', 'Medium', [
                    ['Business & Official Correspondence', 'Enquiry, cancellation, and formal civic complaints'],
                    ['Analytical Data Writing', 'Summarizing trends, comparisons, and contrasts concisely'],
                ]],
            ['Poetry Analysis & Literary Devices', 'Allusion, oxymoron, enjambment, transferred epithet, extended metaphor', 'Medium', [
                    ['Decoding Poetic Symbolism & Irony', 'Evaluating how figurative shifts reinforce theme'],
                    ['Tone, Mood & Rhyme Mechanics', 'Annotating imagery across stanzas with clarity'],
                ]],
            ['Prose Drama, Characterization & Argument', 'Conflict structure, tragic flaw, dialogue subtext, character evaluation', 'Medium', [
                    ['Character Motivation & Conflict', 'Supporting psychological claims with plot turning points'],
                    ['Theme Synthesis Across Texts', 'Comparing empathy, resilience, and freedom motifs'],
                ]],
        ],
    },
    11: {
        Mathematics: [
            ['Sets, Relations & Functions', 'Power sets, Venn identities, domain/range, modulus/signum/greatest integer', 'Medium', [
                    ['Set Operations & De Morgan Laws', 'Cardinal formulas n(A∪B∪C) and symmetric difference'],
                    ['Domain, Range & Real Functions', 'Graphing polynomial, modulus, rational, signum functions'],
                ]],
            ['Trigonometric Functions & Identities', 'Radian measure, compound angles, double/triple angles, trig equations', 'Hard', [
                    ['Sum-to-Product & Multiple Angles', 'cos(A±B), sin 2x, tan 3x identities and proofs'],
                    ['Principal & General Solutions', 'Solving sin x = sin α and cos x = cos α cleanly'],
                ]],
            ['Complex Numbers & Linear Inequalities', 'Argand plane, modulus, conjugate, quadratic roots, linear inequality regions', 'Hard', [
                    ['Algebra & Modulus of z = a+ib', 'Multiplicative inverse, triangle inequality |z1+z2|'],
                    ['Linear Inequalities & Intervals', 'Graphical solution sets and sign scheme analysis'],
                ]],
            ['Permutations, Combinations & Binomial Theorem', 'nPr, nCr identities, circular/repetition cases, Pascal expansion', 'Hard', [
                    ['Counting With Restrictions', 'Gap method, identical objects, committee selections'],
                    ['Binomial Expansion & General Term', 'Finding T_(r+1), independent terms, middle terms'],
                ]],
            ['Straight Lines & Conic Sections', 'Point-slope/normal form, circle, parabola, ellipse, hyperbola eccentricity', 'Hard', [
                    ['Family of Lines & Distance Formula', 'Angle between lines and perpendicular point-to-line distance'],
                    ['Parabola, Ellipse & Hyperbola', 'Focus, directrix, latus rectum, and standard equations'],
                ]],
            ['Limits, Derivatives, 3D & Probability', 'Standard limits, first-principle derivatives, 3D distance, variance, Bayes intro', 'Hard', [
                    ['Evaluating 0/0 Limits & Derivatives', 'lim sin(x)/x = 1, product, quotient differentiation rules'],
                    ['Variance, SD & Axiomatic Probability', 'Grouped dispersion and complementary event laws'],
                ]],
        ],
        Physics: [
            ['Units, Dimensions & Vector Algebra', 'Dimensional consistency, percentage errors, dot/cross vector products', 'Medium', [
                    ['Dimensional Analysis & Error Propagation', 'Deriving formulas and combining fractional measurement errors'],
                    ['Vector Resolution & Dot/Cross Product', 'Component addition, scalar work, torque cross product'],
                ]],
            ['Kinematics & Projectile Motion', 'Instantaneous calculus velocity/acceleration, relative motion, parabolic flight', 'Hard', [
                    ['1D Calculus Kinematics & Graphs', 'v = dx/dt, a = dv/dt, area under v-t curve displacement'],
                    ['Oblique Projectile & Rain-Umbrella', 'Time of flight, max height, horizontal range, relative vectors'],
                ]],
            ['Laws of Motion & Circular Dynamics', 'FBDs, tension pulleys, pseudo forces, limiting friction, banking roads', 'Hard', [
                    ['Multi-Body Pulley & Wedge Systems', 'Constraint equations and static vs kinetic friction'],
                    ['Conical Pendulum & Banked Curves', 'Maximum safe turning speed without skidding'],
                ]],
            ['Work, Power, Collisions & Rotation', 'Conservative forces, elastic/inelastic 1D collisions, COM, moment of inertia', 'Hard', [
                    ['Centre of Mass & Collisions', 'Restitution coefficient e, momentum & KE checks'],
                    ['Torque, Inertia & Rolling Motion', 'Parallel/perpendicular axis theorems, angular momentum'],
                ]],
            ['Gravitation & Properties of Matter', 'Kepler laws, escape speed, Young/bulk modulus, viscosity, Bernoulli theorem', 'Hard', [
                    ['Orbital Velocity, Escape & Satellites', 'Variation of g with altitude/depth and geostationary orbits'],
                    ['Elasticity, Surface Tension & Bernoulli', 'Stress-strain curve, capillary rise, Venturi flow'],
                ]],
            ['Thermodynamics, KTG, SHM & Waves', 'Carnot efficiency, equipartition degrees of freedom, SHM phase, Doppler/beats', 'Hard', [
                    ['Laws of Thermodynamics & KTG', 'Isothermal/adiabatic work, Cp-Cv=R, RMS gas speeds'],
                    ['SHM Energy & Standing Waves', 'Spring/pendulum periods, organ pipes, beat frequency'],
                ]],
        ],
        Chemistry: [
            ['Mole Concept & Atomic Quantum Structure', 'Limiting reagent, molarity/molality, de Broglie, Schrodinger orbitals, Aufbau', 'Hard', [
                    ['Limiting Reagent & Concentration', 'Molarity, molality, mole fraction, empirical stoichiometry'],
                    ['Quantum Numbers (n, l, m, s) & Orbitals', 'Hund rule, Pauli exclusion, nodal planes, half-filled stability'],
                ]],
            ['Periodicity & Chemical Bonding (VSEPR/MO)', 'Ionization/electron gain enthalpy trends, hybridization, MO bond order', 'Hard', [
                    ['VSEPR Shapes & Hybridization', 'sp, sp², sp³, sp³d geometries and dipole moments'],
                    ['Molecular Orbital Theory & H-Bonding', 'Bond order & paramagnetism of O2, B2, N2'],
                ]],
            ['Chemical Thermodynamics & Hess Law', 'Enthalpy ΔH, Born-Haber cycle, entropy ΔS, Gibbs free energy ΔG = ΔH - TΔS', 'Hard', [
                    ['First Law & Bond Enthalpies', 'Calculating enthalpy of formation and combustion'],
                    ['Spontaneity & Entropy Criteria', 'Predicting temperature dependence of ΔG'],
                ]],
            ['Chemical & Ionic Equilibrium', 'Kp vs Kc, Le Chatelier shifts, Ostwald dilution, pH buffers, solubility Ksp', 'Hard', [
                    ['Equilibrium Constant & Le Chatelier', 'Pressure, inert gas, and temperature shifts on Kp/Kc'],
                    ['Buffers, Hydrolysis & Ksp Precipitation', 'Henderson-Hasselbalch pH and common-ion effect'],
                ]],
            ['Redox Reactions & s/p-Block Foundations', 'Oxidation number method, half-reactions, diagonal periodicity, diborane/silicates', 'Medium', [
                    ['Balancing Redox in Acidic/Basic Media', 'Ion-electron vs oxidation number balancing'],
                    ['Group Characteristics & Disproportionation', 'Anomalous first-element chemistry and oxide character'],
                ]],
            ['GOC & Hydrocarbons Mechanisms', 'Inductive/resonance/hyperconjugation, carbocations, Markovnikov, Huckel arenes', 'Hard', [
                    ['Electronic Effects & Reaction Intermediates', 'Carbocation/free-radical stability order and isomerism'],
                    ['Alkanes, Alkenes, Alkynes & Benzene', 'Ozonolysis, peroxide effect, Friedel-Crafts EAS'],
                ]],
        ],
        Biology: [
            ['Biological Classification & Kingdoms', 'Virus/viroid/lichens, Algae to Angiosperms alternation of generations, Phyla', 'Medium', [
                    ['Taxonomic Hierarchy & Fungi Classes', 'Phycomycetes, Ascomycetes, Basidiomycetes, Deuteromycetes'],
                    ['Non-Chordata to Chordata Key Traits', 'Coelom, symmetry, notochord, Cnidaria to Mammalia'],
                ]],
            ['Plant Morphology, Anatomy & Biomolecules', 'Placentation, aestivation, vascular bundles, enzymes, protein/nucleic bonds', 'Hard', [
                    ['Enzyme Kinetics & Biomolecules', 'Km, Vmax, competitive inhibition, peptide & glycosidic bonds'],
                    ['Dicot vs Monocot Root-Stem Anatomy', 'Secondary vascular cambium growth and leaf Kranz anatomy'],
                ]],
            ['Cell Structure, Mitosis & Meiosis', 'Fluid mosaic membrane, chromosome centromeres, Prophase I crossing over', 'Hard', [
                    ['Cell Cycle Checkpoints & DNA Ploidy', 'G1, S DNA doubling, G2, Mitosis equational tracking'],
                    ['Meiosis I Synapsis & Recombination', 'Leptotene to Diakinesis bivalent separation'],
                ]],
            ['Plant Physiology: Photosynthesis & Respiration', 'Z-scheme PSI/PSII, C3 Calvin vs C4 Hatch-Slack, glycolysis, Krebs, ETS', 'Hard', [
                    ['Photophosphorylation & C3/C4 Cycles', 'RuBisCO photorespiration avoidance and chemiosmosis'],
                    ['Glycolysis, Krebs Cycle & RQ', '38 ATP accounting and respiratory quotient substrates'],
                ]],
            ['Human Physiology: Breathing, Blood & Excretion', 'O2 dissociation curve, ECG waves, cardiac output, countercurrent nephron loop', 'Hard', [
                    ['Hb-O2 Bohr Shift & Cardiac Cycle', 'P-QRS-T ECG interpretation and double circulation control'],
                    ['Urine Concentration & JGA Regulation', 'Loop of Henle osmolarity, ADH, and RAAS mechanism'],
                ]],
            ['Neural Impulse & Endocrine Control', 'Sodium-potassium action potential, synapse, sarcomere, pituitary/thyroid axes', 'Hard', [
                    ['Nerve Conduction & Muscle Contraction', 'Resting -70mV polarization, actin-myosin crossbridge'],
                    ['Hormone Second Messengers', 'Hypothalamic feedback and endocrine disorder mechanisms'],
                ]],
        ],
        'Computer Science': [
            ['Computer Systems, Encoding & Boolean Logic', 'Architecture bus width, UTF-8/16, K-maps/Boolean theorems, logic gates', 'Hard', [
                    ['De Morgan Laws & Circuit Synthesis', 'Proving Boolean equivalences via truth tables and NANDs'],
                    ['Signed Integers & Unicode Memory', 'Two complement overflow and multi-byte text storage'],
                ]],
            ['Problem Solving & Computational Complexity', 'Flowcharts, decomposition, time/space tradeoffs, asymptotic growth basics', 'Medium', [
                    ['Algorithm Verification & Dry Runs', 'Catching off-by-one invariants in loop design'],
                    ['Comparing Brute Force vs Efficient Algorithms', 'Linear O(n) vs logarithmic O(log n) search behaviour'],
                ]],
            ['Python / Java Flow Control & Series', 'Conditionals, nested loops, math series convergence, exception basics', 'Medium', [
                    ['Nested Iteration & Pattern Algorithms', 'Building crisp matrix and sequence computations'],
                    ['Defensive Input Validation', 'Handling invalid data types and edge cases safely'],
                ]],
            ['Strings, Lists, Tuples & Dictionaries', 'Mutability, shallow/deep copy, slicing, hashing in dictionaries/maps', 'Hard', [
                    ['Mutable Lists vs Immutable Tuples', 'Aliasing pitfalls, list comprehensions, frequency maps'],
                    ['Dictionary Lookup & Nesting', 'O(1) key-value indexing and complex JSON structures'],
                ]],
            ['Searching, Sorting & Data Modules', 'Binary search, insertion/bubble sort invariants, statistics & math libraries', 'Hard', [
                    ['Insertion & Bubble Sort Mechanics', 'Best/worst-case swaps and early-exit optimizations'],
                    ['Modular Decomposition', 'Clean interfaces, pure helper methods, unit test cases'],
                ]],
            ['Digital Society, Privacy & Cyber Law', 'Encryption, GDPR/IT Act ethics, IPR licensing, e-waste sustainability', 'Easy', [
                    ['Cyber Forensics & Threat Vectors', 'Malware analysis, spoofing prevention, safe cryptography'],
                    ['Open Source, Plagiarism & Digital Ethics', 'Attribution norms and responsible computing'],
                ]],
        ],
        'Social Science': [
            ['Writing, Cities & Early Empires', 'Mesopotamia cuneiform, Roman three continents, Genghis Khan Yassa steppe law', 'Medium', [
                    ['Mesopotamian Urbanism & Writing', 'Temple economy, Mari trade, and early legal scribes'],
                    ['Nomadic & Mediterranean Empires', 'Imperial governance, taxation, and trade networks'],
                ]],
            ['Changing Cultural Traditions & Industrialization', 'Renaissance humanism, Scientific Revolution, Britain industrial mechanization', 'Hard', [
                    ['Humanism & Printing Transformation', 'Artistic realism, Copernicus/Galileo, secular scholarship'],
                    ['Industrial Factory System', 'Steam power, urbanization, and labour reform movements'],
                ]],
            ['Constitution Philosophy & Rights Framework', 'Why constitutions limit power, Fundamental Rights, Directive Principles, Election reforms', 'Medium', [
                    ['Rights vs Directive Principles', 'Enforceable Article 32 writs vs welfare policy goals'],
                    ['Parliamentary Executive & Federalism', 'Prime Minister Cabinet accountability and Governor role'],
                ]],
            ['Physical Geography: Geomorphology & Climatology', 'Interior seismic waves, plate tectonics, atmospheric pressure belts, cyclones', 'Hard', [
                    ['Continental Drift to Plate Tectonics', 'Subduction zones, sea-floor spreading, volcanic arcs'],
                    ['Atmospheric Circulation & Jet Streams', 'Hadley, Ferrel, Polar cells and El Nino shifts'],
                ]],
            ['India Physical Environment & Natural Hazards', 'Indian physiography, drainage systems, monsoon variability, disaster resilience', 'Medium', [
                    ['Himalayan vs Peninsular Evolution', 'Tectonic uplift vs Gondwana shield geology'],
                    ['Floods, Droughts & Landslide Mapping', 'Preventive watershed planning and climate resilience'],
                ]],
            ['Statistical Economics & Indian Planning', 'Mean/median/correlation basics, 1950–1990 Five-Year Plans vs 1991 LPG reforms', 'Hard', [
                    ['Liberalisation, Privatisation, Globalisation', '1991 BOP crisis, RBI banking reforms, WTO shifts'],
                    ['Human Capital & Poverty Metrics', 'Lorenz dispersion, employment elasticity, rural credit'],
                ]],
        ],
        English: [
            ['Reading Comprehension & Note-Making', 'Precis compression, abbreviation keys, sub-headings, inferential synthesis', 'Medium', [
                    ['Structured Note-Making Format', 'Indented hierarchy and concise keyword abstraction'],
                    ['Inference & Tone Recognition', 'Tracing irony, skepticism, and persuasive appeal'],
                ]],
            ['Advanced Grammar: Clauses & Modals', 'Nominalization, complex relative/adverbial subordination, gap-filling', 'Hard', [
                    ['Subordinating Adverbial Clauses', 'Concession, condition, contrast, and manner links'],
                    ['Error Diagnostics & Tense Harmony', 'Eliminating dangling participles and tense drift'],
                ]],
            ['Persuasive Debates, Speeches & Classifieds', 'Formal notice, poster rhetoric, speech openings, debate rebuttals', 'Medium', [
                    ['Framing Formal Debates & Speeches', 'Anticipating counter-arguments with empirical backing'],
                    ['Concise Public Notices & Invitations', 'Precision within 50-word formal constraints'],
                ]],
            ['Prose Themes & Psychological Realism', 'Nostalgia, intergenerational tension, scientific curiosity, adventure narratives', 'Medium', [
                    ['Narrative Voice & Foreshadowing', 'How first-person bias shapes reader perception'],
                    ['Symbolism in Modern Short Fiction', 'Analyzing recurring motifs and turning-point scenes'],
                ]],
            ['Poetic Rhythm, Contrast & Paradox', 'Transience, nature conservation, childhood loss, dramatic monologue craft', 'Hard', [
                    ['Extended Metaphor & Paradox', 'Interpreting ironic contrasts in contemporary poetry'],
                    ['Structural Tone Transitions', 'Identifying volta and emotional resolution'],
                ]],
            ['Critical Argumentation & Comparative Essays', 'Synthesizing evidence across two extracts cleanly into structured prose', 'Hard', [
                    ['Cohesive Paragraph Architecture', 'Topic claims, textual evidence, and analytical commentary'],
                    ['Comparative Thematic Critique', 'Examining shared human dilemmas across genres'],
                ]],
        ],
    },
    12: {
        Mathematics: [
            ['Relations, Functions & Inverse Trig', 'Reflexive/symmetric/transitive equivalence, bijections, arcsin/arccos domains', 'Hard', [
                    ['Equivalence Relations & Bijections', 'Proving one-one onto mappings and invertible compositions'],
                    ['Inverse Trigonometric Principal Values', 'Simplifying arctan x + arctan y and domain bounds'],
                ]],
            ['Matrices, Determinants & Linear Systems', 'Skew-symmetric split, adjoint A(adj A)=|A|I, consistency of AX = B', 'Hard', [
                    ['Determinant Properties & Area/Minors', 'Row-column transformations and singularity condition |A|=0'],
                    ['Matrix Inverse & System Solutions', 'Solving 3x3 linear equations via X = A⁻¹B'],
                ]],
            ['Continuity, Differentiability & Applications', 'Chain/implicit/logarithmic differentiation, Rolle/MVT, maxima & minima', 'Hard', [
                    ['Implicit & Parametric Derivatives', 'Logarithmic differentiation of f(x)^g(x) and d²y/dx²'],
                    ['Increasing/Decreasing & Maxima/Minima', 'First/second derivative tests and inscribed geometry optimization'],
                ]],
            ['Integrals & Differential Equations', 'Substitution, partial fractions, integration by parts, King property, linear DE', 'Hard', [
                    ['Definite Integral Properties & Areas', 'Applying ∫₀ᵃ f(x)dx = ∫₀ᵃ f(a-x)dx and curve areas'],
                    ['Variable Separable & Linear ODEs', 'Homogeneous DEs and dy/dx + Py = Q integrating factors'],
                ]],
            ['Vectors & Three-Dimensional Geometry', 'Dot/cross/scalar triple product, symmetric line equations, skew-line distance', 'Hard', [
                    ['Direction Cosines & Vector Angles', 'Projection vectors and coplanarity criteria'],
                    ['Shortest Distance Between Skew Lines', 'Cartesian and vector distance formula |(a2-a1)·(b1×b2)|/|b1×b2|'],
                ]],
            ['Linear Programming & Bayes Probability', 'Feasible corner-point optimization, conditional P(E|F), Bayes Theorem', 'Hard', [
                    ['LPP Corner-Point Method', 'Bounded and unbounded feasible region verification'],
                    ['Bayes Theorem & Random Variables', 'Posterior likelihood revision and mean expectation E(X)'],
                ]],
        ],
        Physics: [
            ['Electrostatics & Capacitance', 'Coulomb vector law, Gauss electric flux, equipotentials, dielectric capacitors', 'Hard', [
                    ['Gauss Law Symmetry Applications', 'Field due to infinite line, plane sheet, and spherical shell'],
                    ['Energy Density & Capacitor Networks', 'Series/parallel U = ½CV² and dielectric insertion shifts'],
                ]],
            ['Current Electricity & Kirchhoff Circuits', 'Drift velocity mobility, Kirchhoff junction/loop laws, Wheatstone, meter bridge', 'Hard', [
                    ['Drift Speed & Cell Combinations', 'Terminal potential V = E - Ir and series/parallel cells'],
                    ['Kirchhoff Loop & Bridge Balance', 'Solving multi-loop circuits and Wheatstone null points'],
                ]],
            ['Moving Charges, Magnetism & EMI', 'Biot-Savart, Ampere circuital law, cyclotron, Faraday/Lenz laws, inductors', 'Hard', [
                    ['Lorentz Force & Moving Coil Galvanometer', 'Shunt ammeter / high-R voltmeter conversion formulas'],
                    ['Faraday Motional EMF & Mutual Inductance', 'Bℓv induced EMF and co-axial solenoid coupling'],
                ]],
            ['Alternating Current & Electromagnetic Waves', 'Phasors, LCR series impedance Z, Q-factor resonance, transformers, EM spectrum', 'Hard', [
                    ['LCR Resonance & Power Factor', 'Impedance triangle, wattless current, cosφ = R/Z'],
                    ['Displacement Current & EM Spectrum', 'Maxwell symmetry and radio-to-gamma frequency bands'],
                ]],
            ['Ray Optics & Wave Optics', 'Prism minimum deviation, microscopes, Huygens wavefronts, YDSE interference, diffraction', 'Hard', [
                    ['Lensmaker Equation & Optical Telescopes', 'Magnifying power of astronomical/compound instruments'],
                    ['YDSE Fringe Width & Single-Slit Diffraction', 'Coherent path difference λD/d and Brewster polarization'],
                ]],
            ['Dual Nature, Atoms, Nuclei & Semiconductors', 'Photoelectric Einstein law, Bohr radius/energy, binding energy, p-n diodes', 'Hard', [
                    ['Photoelectric Stopping Potential & Bohr', 'hc/λ = φ₀ + eV₀ and Balmer spectral transitions'],
                    ['p-n Junction Rectifiers & Logic Gates', 'Forward/reverse bias, Zener/full-wave rectifier physics'],
                ]],
        ],
        Chemistry: [
            ['Solutions & Electrochemistry', 'Raoult law, azeotropes, Van\'t Hoff i, Nernst equation, Kohlrausch law, fuel cells', 'Hard', [
                    ['Colligative Properties & Osmotic Pressure', 'ΔTb, ΔTf, π = iCRT molecular mass determination'],
                    ['Nernst Equation & Molar Conductivity', 'E = E° - (0.0591/n)logQ and ΔG° = -nFE°'],
                ]],
            ['Chemical Kinetics & Surface/Rate Theory', 'Rate law, zero/first-order half-lives, Arrhenius activation energy, collision theory', 'Hard', [
                    ['Integrated First-Order Kinetics', 't_1/2 = 0.693/k independent of concentration and graphs'],
                    ['Arrhenius Plot & Activation Energy', 'Logarithmic k2/k1 temperature shift and catalyst effect'],
                ]],
            ['d/f-Block & Coordination Chemistry', 'Variable oxidation states, lanthanoid contraction, Werner theory, CFT Δ₀, isomerism', 'Hard', [
                    ['KMnO4 / K2Cr2O7 & Magnetic Moments', 'Spin-only μ = √(n(n+2)) BM and colour transitions'],
                    ['CFT Splitting & IUPAC Coordination Names', 'High/low-spin d-orbital filling and spectrochemical series'],
                ]],
            ['Haloalkanes, Alcohols, Phenols & Ethers', 'SN1 racemization vs SN2 inversion, Reimer-Tiemann, Williamson ether synthesis', 'Hard', [
                    ['SN1 vs SN2 Stereochemistry', 'Carbocation stability vs backside Walden inversion'],
                    ['Phenols Acidity & Coupling Reactions', 'Resonance stabilization, Lucas test, Kolbe synthesis'],
                ]],
            ['Aldehydes, Ketones, Carboxylics & Amines', 'Aldol, Cannizzaro, Tollen/Fehling, Hinsberg, diazonium coupling, basicity order', 'Hard', [
                    ['Carbonyl Addition & Named Condensations', 'Cross-aldol, Clemmensen, Wolff-Kishner, HVZ reactions'],
                    ['Amines Basicity & Diazonium Chemistry', 'Gas vs aqueous methyl/ethyl basicity and Sandmeyer'],
                ]],
            ['Biomolecules & Polymers Overview', 'Glucose Haworth rings, glycosidic linkages, protein alpha-helix, DNA/RNA bases', 'Medium', [
                    ['Reducing Sugars, Starch & Cellulose', 'Anomeric α/β links and denaturation of proteins'],
                    ['Nucleic Acids, Vitamins & Vitamins', 'Purine-pyrimidine H-bonding and deficiency roles'],
                ]],
        ],
        Biology: [
            ['Sexual Reproduction in Plants & Humans', 'Double fertilization, micro/megasporogenesis, spermatogenesis, hormones, placenta', 'Medium', [
                    ['Embryo Sac & Apomixis', '7-celled 8-nucleate embryo sac and triple fusion endosperm'],
                    ['Gametogenesis & Menstrual Cycle', 'FSH, LH surge, progesterone corpus luteum regulation'],
                ]],
            ['Principles & Molecular Basis of Inheritance', 'Linkage, codominance, Meselson-Stahl, transcription, Lac operon, DNA fingerprinting', 'Hard', [
                    ['Non-Mendelian Inheritance & Pedigrees', 'Blood groups IA/IB/i, Morgan linkage, sex-linked disorders'],
                    ['Replication, Genetic Code & Lac Operon', 'Okazaki fragments, RNA splicing introns/exons, VNTR'],
                ]],
            ['Evolution & Origin of Life', 'Miller-Urey, Hardy-Weinberg p²+2pq+q²=1, adaptive radiation, human evolution', 'Medium', [
                    ['Natural Selection Types & Hardy-Weinberg', 'Stabilizing, directional, disruptive shifts and genetic drift'],
                    ['Homologous vs Analogous Evidence', 'Darwin finches vs marsupial convergent evolution'],
                ]],
            ['Human Health, Immunity & Microbes', 'B/T-lymphocytes, IgG/IgE antibodies, ELISA/HIV, oncogenes, BOD sewage', 'Medium', [
                    ['Active vs Passive Immunity & AIDS', 'T-helper CD4 depletion and ELISA/PCR diagnostics'],
                    ['Microbes in Biocontrol & Industry', 'Cyclosporin A, statins, Bt spores, methanogen biogas'],
                ]],
            ['Biotechnology Principles & Applications', 'Restriction EcoRI, pBR322 vector, PCR Taq amplification, Bt cotton, RNAi, gene therapy', 'Hard', [
                    ['Cloning Vectors & Gel Electrophoresis', 'Palindrome sticky ends, insertional inactivation, bioreactors'],
                    ['Transgenic Crops & Human Insulin', 'A/B disulfide insulin engineering and ADA SCID therapy'],
                ]],
            ['Ecology, Ecosystems & Biodiversity', 'Logistic dN/dt, Gross/Net NPP, ecological pyramids, species-area S = CA^Z, hotspots', 'Easy', [
                    ['Population Growth & Interactions', 'Mutualism, commensalism, parasitism, Lotka-Volterra'],
                    ['In-Situ vs Ex-Situ Conservation', 'Sacred groves, hotspots, and IUCN Red List criteria'],
                ]],
        ],
        'Computer Science': [
            ['Python Functions, Recursion & Complexity', 'Mutable defaults, positional/keyword args, binary/recursive file processing', 'Hard', [
                    ['Passing Mutable Objects & Scope', 'Avoiding side-effect mutations and tracing recursion stacks'],
                    ['Big-O Algorithmic Complexity', 'Analyzing nested loop vs hash-map runtime scaling'],
                ]],
            ['File Handling: Text, Binary & CSV', 'Buffered I/O, pickle serialization, seek/tell pointers, CSV DictReader', 'Medium', [
                    ['Text vs Binary Record Streams', 'Using with-open context managers and byte offsets'],
                    ['Parsing & Aggregating CSV Data', 'Cleaning delimited datasets safely without exceptions'],
                ]],
            ['Data Structures: Stacks & Queues', 'LIFO stack push/pop, infix-to-postfix conversion, FIFO queue circular arrays', 'Hard', [
                    ['Stack Underflow/Overflow & Postfix', 'Evaluating RPN postfix expressions using stacks'],
                    ['Queue Variants & Scheduling', 'BFS queues, deques, and buffer implementations'],
                ]],
            ['Relational Algebra & Advanced SQL', 'Natural/inner/left joins, GROUP BY, HAVING, subqueries, DB-API cursor binding', 'Hard', [
                    ['JOINs & Grouped Aggregations', 'WHERE row filter vs HAVING group filter accuracy'],
                    ['Parameterized SQL Queries', 'Preventing SQL injection in backend connectors'],
                ]],
            ['Computer Networks & Transport Architecture', 'Circuit vs packet switching, IPv4/MAC addressing, TCP handshake, protocols', 'Medium', [
                    ['Switching, Bandwidth & Protocols', 'VoIP vs HTTP transport, POP3/IMAP, DNS hierarchy'],
                    ['Network Security & Firewalls', 'Symmetric vs asymmetric TLS encryption and DMZ'],
                ]],
            ['Concurrency, APIs & Software Engineering', 'REST JSON schemas, HTTP verbs, asynchronous calls, unit test design', 'Medium', [
                    ['Idempotent REST Contracts', 'GET/POST/PUT/DELETE status codes and schema validation'],
                    ['Testing Edge Cases & Modularity', 'Designing deterministic tests and handling timeouts'],
                ]],
        ],
        'Social Science': [
            ['Nationalism, Partition & Making of India', 'Harappan archaeology insights, 1857 chronicles, Gandhi Salt March, Constituent debates', 'Hard', [
                    ['Constituent Assembly Debates', 'Language compromise, federalism, and minority safeguards'],
                    ['Sources of Modern History', 'Evaluating colonial archives alongside vernacular memoirs'],
                ]],
            ['Contemporary World Politics', 'End of bipolarity, EU/ASEAN centres, UN Security Council reform, globalization', 'Medium', [
                    ['Multipolar Alliances & Security', 'Traditional vs non-traditional climate/pandemic security'],
                    ['Environmental Commons & Treaties', 'Kyoto, Paris Accords, common-but-differentiated duty'],
                ]],
            ['Indian Politics Since Independence', 'Congress dominance, linguistic states, Emergency crisis, Mandal & coalition era', 'Hard', [
                    ['One-Party Dominance to Coalitions', 'Regional aspirations in Punjab, Northeast, Tamil Nadu'],
                    ['Democratic Backsliding & Institutions', '1975 Emergency lessons and electoral reforms'],
                ]],
            ['Macroeconomics: National Income & Banking', 'GDP circular flow, Value Added Method, RBI repo/CRR tools, fiscal deficit', 'Hard', [
                    ['GDP, GNP & Value-Added Accounting', 'Reconciling factor cost, basic prices, and market prices'],
                    ['RBI Monetary Policy & Fiscal Balance', 'Open-market operations, repo rate, and inflation control'],
                ]],
            ['Indian Economic Development (1947–Now)', 'Pre-1991 stagnation, Green Revolution, human capital, sustainable GDP', 'Medium', [
                    ['LPG Reforms & Agricultural Credit', 'Transitioning informal workers and MSME productivity'],
                    ['India-China-Pakistan Indicators', 'Comparative HDI, demographic dividend, and literacy'],
                ]],
            ['Human Geography & Global Resources', 'Demographic transition, quaternary sectors, trans-continental transport corridors', 'Medium', [
                    ['Primary to Quinary Economic Activities', 'High-tech clusters, Suez/Panama maritime chokepoints'],
                    ['Indian Urbanization & Land Planning', 'Sustainable water harvesting and smart urban transport'],
                ]],
        ],
        English: [
            ['Advanced Critical Reading & Case Inference', 'Discursive nuance, statistical correlation synthesis, tone evaluation', 'Hard', [
                    ['Evaluating Rhetoric & Implicit Claims', 'Distinguishing satire, irony, and empirical evidence'],
                    ['Data-Backed Synthesis Questions', 'Validating inferences strictly against passage text'],
                ]],
            ['Precision Grammar, Style & Transformation', 'Inversion, subjunctive mood, cleft emphasis, concise academic syntax', 'Hard', [
                    ['Negative Inversion & Subjunctives', 'Seldom have, were he to, had they known structures'],
                    ['Eliminating Wordiness & Ambiguity', 'Parallelism and active precision in formal reports'],
                ]],
            ['Editorial, Job Application & Report Craft', 'Cover letter + bio-data, formal invitations/replies, investigative magazine reports', 'Medium', [
                    ['Formal Invitations & Refusals', 'Card-format vs first-person letter conventions'],
                    ['Magazine Article vs Field Report', 'Balancing journalistic objectivity and thematic engagement'],
                ]],
            ['Prose Studies: Identity, Justice & Freedom', 'Linguistic oppression, courage over fear, Gandhian Champaran ethics, interviews', 'Hard', [
                    ['Historical Empathy & Resistance', 'Tracing moral awakening through narrative turning points'],
                    ['Media, Celebrity & Subtext', 'Evaluating interview ethics and unreliable perspective'],
                ]],
            ['Modern Poetry: Permanence, Stillness & Beauty', 'Keatsian beauty, anti-war silence, social inequity vs roadside artifice', 'Hard', [
                    ['Symbolic Imagery & Antithesis', 'Analyzing paradox and recurring natural motifs'],
                    ['Authorial Restraint & Irony', 'How tone exposes systemic social indifference'],
                ]],
            ['Drama, Sci-Fi & Empathy Criticism', 'Time distortion, anti-colonial resistance, empathy vs prejudice in society', 'Medium', [
                    ['Cross-Textual Thematic Synthesis', 'Connecting alienation and courage across prose extracts'],
                    ['Structured Literary Essays', 'Thesis assertion supported by concise quotation analysis'],
                ]],
        ],
    },
};
function applyBoardOverlay(gradeNum, board, subjectName, topics) {
    const b = normalizeBoard(board);
    const cloneWithPrefix = (idx, newName, newDesc, newSubs) => {
        const old = topics[idx];
        topics[idx] = {
            id: makeId('top', gradeNum, b, `${subjectName}_${newName}`),
            subject: subjectName,
            name: newName,
            description: `${newDesc} (${b} Class ${gradeNum})`,
            difficulty: old.difficulty,
            subtopics: newSubs.map(([sName, sDesc]) => ({
                id: makeId('sub', gradeNum, b, `${subjectName}_${sName}`),
                name: sName,
                description: `${sDesc} — ${BOARD_NOTES[b] || BOARD_NOTES.CBSE}`,
                difficulty: old.difficulty,
            })),
        };
    };
    if (b === 'ICSE') {
        if (subjectName === 'Mathematics' && gradeNum === 10) {
            cloneWithPrefix(0, 'Commercial Math: GST, Banking & Shares', 'Recurring deposit maturity, GST input credit, shares & dividends', [
                ['Recurring Deposit & Banking Formula', 'I = P·n(n+1)/2 · r/1200 and maturity calculations'],
                ['GST, Shares & Dividends', 'CGST/SGST tax credit and nominal vs market share yield'],
            ]);
            cloneWithPrefix(1, 'Linear Inequations & Matrices', 'Solution sets on number line, 2x2 matrix multiplication, transformations', [
                ['Linear Inequations on Real Line', 'Graphical intervals and replacement sets W, Z, R'],
                ['2x2 Matrix Algebra & Identities', 'Non-commutative AB != BA and solving A² + kI'],
            ]);
        }
        else if (subjectName === 'Mathematics' && gradeNum === 9) {
            cloneWithPrefix(0, 'Rational/Irrational Numbers & Compound Interest', 'CISCE surd proofs, compounding without formula & growth/depreciation', [
                ['Compound Interest Without Formula', 'Year-by-year interest, successive rates, depreciation'],
                ['Rationalisation & Indices Laws', 'Surds and fractional exponent simplification'],
            ]);
            cloneWithPrefix(2, 'Expansions, Factorisation & Logarithms', '(a±b)³ expansions, simultaneous linear systems, base-10 logarithms', [
                ['Logarithmic Laws & Conversions', 'Converting a^x = b and log(mn), log(m/n) identities'],
                ['Simultaneous Cross-Multiplication', 'Solving coupled equations cleanly'],
            ]);
        }
        else if (subjectName === 'Mathematics' && gradeNum <= 8 && gradeNum >= 6) {
            cloneWithPrefix(5, 'Sets, Venn Diagrams & Data Handling', 'Roster/set-builder form, union, intersection, complement, Venn problems', [
                ['Sets & Venn Diagram Regions', 'Cardinal number n(A∪B) and disjoint sets'],
                ['Frequency Graphs & Statistics', 'Mean, median, and bar chart interpretation'],
            ]);
        }
        else if (subjectName === 'Computer Science' && gradeNum >= 8 && gradeNum <= 10) {
            cloneWithPrefix(0, 'Java OOP: Classes, Objects & Encapsulation', 'BlueJ OOP design, encapsulation, abstraction, polymorphism, inheritance', [
                ['Four Pillars of OOP in Java', 'Class blueprints, heap instances, and access specifiers'],
                ['Primitive Types & Wrapper Classes', 'Type casting, Autoboxing, Scanner input parsing'],
            ]);
            cloneWithPrefix(1, 'Constructors, Methods & Overloading', 'Default/parameterized constructors, static vs pure methods, call-by-value', [
                ['Method Overloading & Return Types', 'Designing modular Java functions cleanly'],
                ['Constructors & this Keyword', 'Initializing object fields cleanly upon creation'],
            ]);
            cloneWithPrefix(2, 'Java Arrays, Searching & Sorting', '1D arrays, binary search, bubble & selection sort in Java', [
                ['Binary Search vs Linear Search', 'Midpoint narrowing on sorted integer arrays'],
                ['Bubble & Selection Sort Loops', 'Swapping elements in ascending/descending order'],
            ]);
            cloneWithPrefix(3, 'Java String Class & Library Methods', 'charAt, substring, indexOf, compareTo, palindrome & piglatin problems', [
                ['Core String Manipulation Methods', 'Immutability, Character.isUpperCase, StringBuilder'],
                ['Word & Pattern Parsing', 'Tokenizing sentences and vowel transformations'],
            ]);
        }
        else if (subjectName === 'Computer Science' && gradeNum >= 11) {
            cloneWithPrefix(2, 'Java Recursion, Strings & File I/O', 'ISC recursive algorithms, StringTokenizer, FileReader/BufferedReader', [
                ['Recursive Tracing & Base Cases', 'Recursive GCD, binary search, and digit problems'],
                ['Text & Binary Streams in Java', 'DataInputStream and exception handling try-catch'],
            ]);
            cloneWithPrefix(3, 'Java Inheritance, Interfaces & Stacks/Queues', 'extends, super, abstract classes, FIFO queues, LIFO stacks, linked lists', [
                ['Dynamic Method Dispatch & Interfaces', 'Polymorphic overrides and super constructor chaining'],
                ['Array-Backed Stacks, Queues & Deques', 'Implementing push/pop and circular ring buffers'],
            ]);
        }
        else if (subjectName === 'Physics' && gradeNum === 10) {
            cloneWithPrefix(5, 'Calorimetry & Nuclear Radioactivity', 'Specific heat Q = mcΔT, latent heat of fusion, alpha/beta/gamma decay', [
                ['Method of Mixtures Calorimetry', 'Thermal equilibrium m1c1ΔT1 = m2c2ΔT2 and ice melting'],
                ['Radioactivity & Fission/Fusion', 'Alpha/beta nuclear balancing and radiation safety'],
            ]);
        }
    }
    else if (b === 'WBBSE') {
        if (subjectName === 'Mathematics' && gradeNum === 10) {
            cloneWithPrefix(0, 'Simple, Compound Interest & Partnership', 'WBBSE Ganit Prakash ratio-based partnership capital and CI/SI models', [
                ['Partnership Capital & Profit Split', 'Compound partnership with time-weighted investment'],
                ['Uniform Growth & Compound Interest', 'Population growth and depreciation equations'],
            ]);
            cloneWithPrefix(1, 'Quadratic Equations, Surds & Variation', 'Sridhara Acharya quadratic formula, surd conjugates, joint variation', [
                ['Mixed Quadratic Surds', 'Rationalising surds and root nature checks'],
                ['Direct, Inverse & Joint Variation', 'Proportional constant k problems'],
            ]);
        }
    }
    else if (b === 'BSEB') {
        if (subjectName === 'Social Science' && gradeNum === 10) {
            cloneWithPrefix(1, 'Nationalism in India & Bihar Heritage', 'Champaran Indigo Satyagraha, Kunwar Singh 1857 legacy, Mass Movements', [
                ['Champaran Satyagraha & Peasant Leagues', 'Role of Bihar farmers and 1917 turning point'],
                ['Salt March to Quit India', 'Kisan Sabha movements and national independence'],
            ]);
        }
    }
    else if (b === 'CAIE') {
        if (subjectName === 'Physics' && gradeNum <= 10 && gradeNum >= 9) {
            cloneWithPrefix(5, 'Thermal Physics & Space Astrophysics', 'Specific heat capacity, cosmic redshift, Hubble law, star life cycle', [
                ['Kinetic Particle Thermal Expansion', 'Conduction, convection, infrared radiation efficiency'],
                ['Stellar Evolution & Cosmology', 'Main sequence stars, supernovae, CMBR redshift'],
            ]);
        }
    }
    return topics;
}
function buildTopicsForGradeAndBoard(gradeNum, board) {
    const b = normalizeBoard(board);
    const boardNote = BOARD_NOTES[b] || BOARD_NOTES.CBSE;
    const clampedGrade = Math.min(12, Math.max(5, gradeNum || 10));
    const gradeSyllabus = GRADE_SYLLABI[clampedGrade] || GRADE_SYLLABI[10];
    const result = {};
    for (const [subjectName, rawList] of Object.entries(gradeSyllabus)) {
        const built = rawList.map(([name, description, difficulty, subtopics]) => ({
            id: makeId('top', clampedGrade, b, `${subjectName}_${name}`),
            subject: subjectName,
            name,
            description: `${description} (${b} Class ${clampedGrade})`,
            difficulty,
            subtopics: subtopics.map(([sName, sDesc]) => ({
                id: makeId('sub', clampedGrade, b, `${subjectName}_${sName}`),
                name: sName,
                description: `${sDesc} — ${boardNote}`,
                difficulty,
            })),
        }));
        result[subjectName] = applyBoardOverlay(clampedGrade, b, subjectName, built);
    }
    return result;
}
export async function resolveStudentAcademicContext(params) {
    const cleanUserId = (params.userId || '').trim();
    const isGuestPlaceholder = !cleanUserId ||
        cleanUserId === 'demo-user-123' ||
        cleanUserId.startsWith('duelist_') ||
        cleanUserId.startsWith('explorer-') ||
        cleanUserId.startsWith('player-');
    let profile = null;
    if (!isGuestPlaceholder) {
        try {
            profile = await getProfile(cleanUserId);
        }
        catch (_) {
            profile = null;
        }
    }
    const reqGrade = params.grade?.trim();
    const reqBoard = (params.board || params.curriculum)?.trim();
    const reqClassId = params.classId?.trim();
    const effectiveGradeHint = reqGrade || profile?.grade;
    const effectiveBoardHint = reqBoard || profile?.curriculum;
    // Prioritize explicit (grade, board) from the current request so switching class/board is never
    // overridden by an older stored profile.class_id; validate classId compatibility when both exist.
    let effectiveClassId;
    if (reqGrade || reqBoard) {
        const expectedDetId = buildDeterministicClassId(effectiveGradeHint, effectiveBoardHint);
        if (reqClassId && reqClassId.toLowerCase() === expectedDetId.toLowerCase()) {
            effectiveClassId = reqClassId;
        }
        else if (profile?.class_id && String(profile.class_id).trim().toLowerCase() === expectedDetId.toLowerCase()) {
            effectiveClassId = String(profile.class_id).trim();
        }
        else {
            effectiveClassId = undefined;
        }
    }
    else {
        effectiveClassId =
            (reqClassId && reqClassId.length > 0 ? reqClassId : undefined) ||
                (profile?.class_id && String(profile.class_id).trim()) ||
                undefined;
    }
    const classRow = await resolveClassRow({
        classId: effectiveClassId,
        grade: effectiveGradeHint,
        board: effectiveBoardHint,
    });
    const grade = normalizeGrade(classRow.name);
    const board = normalizeBoard(classRow.board);
    let resolvedFrom = 'default';
    if (reqGrade || reqBoard || reqClassId)
        resolvedFrom = 'request';
    else if (profile?.exists_in_db)
        resolvedFrom = 'profile_db';
    else if (profile)
        resolvedFrom = 'profile_store';
    return {
        userId: cleanUserId || undefined,
        classId: classRow.id,
        grade,
        gradeNumber: extractGradeNumber(grade),
        gradeKey: normalizeGradeKey(grade),
        board,
        resolvedFrom,
    };
}
export async function getStudentCurriculumForContext(context, subjectFilter) {
    const catalogBySubject = buildTopicsForGradeAndBoard(context.gradeNumber, context.board);
    // 1. Try reading real DB subjects/topics for this exact class_id (which binds both Class & Board)
    const dbTopicsBySubject = {};
    if (canUseSupabase()) {
        try {
            const { data: dbSubjects, error: sErr } = await withTimeout(supabase.from('subject').select('id, name, description').eq('class_id', context.classId).limit(30), 1800);
            if (!sErr && dbSubjects && dbSubjects.length > 0) {
                const subjIds = dbSubjects.map((s) => s.id);
                const subjNameById = new Map(dbSubjects.map((s) => [s.id, s.name]));
                const { data: dbTopics } = await withTimeout(supabase.from('topic').select('*').in('subject_id', subjIds).limit(80), 1800);
                if (dbTopics && dbTopics.length > 0) {
                    const topicIds = dbTopics.map((t) => t.id);
                    const { data: dbSubtopics } = await withTimeout(supabase.from('subtopic').select('*').in('topic_id', topicIds).limit(200), 1800);
                    recordSupabaseSuccess();
                    for (const t of dbTopics) {
                        const rawSubjName = subjNameById.get(t.subject_id) || 'General';
                        const canonicalSubj = normalizeSubjectName(rawSubjName) || rawSubjName;
                        if (!dbTopicsBySubject[canonicalSubj])
                            dbTopicsBySubject[canonicalSubj] = [];
                        const childSubs = (dbSubtopics || []).filter((s) => s.topic_id === t.id);
                        dbTopicsBySubject[canonicalSubj].push({
                            id: t.id,
                            subject: canonicalSubj,
                            name: t.name,
                            description: t.description || '',
                            difficulty: t.difficulty || 'Medium',
                            subtopics: childSubs.map((s) => ({
                                id: s.id,
                                name: s.name,
                                description: s.description || '',
                                difficulty: s.difficulty || 'Medium',
                            })),
                        });
                    }
                }
            }
        }
        catch (e) {
            recordSupabaseFailure(e);
        }
    }
    else if (canUseDrizzle()) {
        try {
            recordDrizzleSuccess();
        }
        catch (e) {
            recordDrizzleFailure(e);
        }
    }
    // 2. Merge & deduplicate DB subjects/topics with structured (grade, board) syllabus catalog (>= 6 unique topics each)
    const subjects = [];
    const allSubjectNames = new Set([
        ...Object.keys(catalogBySubject),
        ...Object.keys(dbTopicsBySubject),
    ]);
    for (const sName of allSubjectNames) {
        const dbList = dbTopicsBySubject[sName] || [];
        const catList = catalogBySubject[sName] || [];
        const seenNames = new Set();
        const seenIds = new Set();
        const mergedTopics = [];
        for (const t of [...dbList, ...catList]) {
            const cleanName = (t.name || '').trim().toLowerCase();
            if (!cleanName || seenNames.has(cleanName) || seenIds.has(t.id))
                continue;
            seenNames.add(cleanName);
            seenIds.add(t.id);
            mergedTopics.push(t);
        }
        subjects.push({
            id: makeId('subj', context.gradeNumber, context.board, sName),
            name: sName,
            description: `${context.board} ${context.grade} ${sName}`,
            topics: mergedTopics,
        });
    }
    const normFilter = normalizeSubjectName(subjectFilter);
    const filteredSubjects = normFilter
        ? subjects.filter((s) => s.name.toLowerCase() === normFilter.toLowerCase() ||
            s.name.toLowerCase().includes(normFilter.toLowerCase()) ||
            (normFilter === 'Science' && ['Physics', 'Chemistry', 'Biology'].includes(s.name)))
        : subjects;
    const activeSubjects = filteredSubjects.length > 0 ? filteredSubjects : subjects;
    let topics;
    if (normFilter === 'Science' && activeSubjects.length > 1) {
        // Interleave Physics, Chemistry, Biology so Science views show balanced chapters across all 3 disciplines
        const interleaved = [];
        const maxLen = Math.max(...activeSubjects.map((s) => s.topics.length));
        for (let i = 0; i < maxLen; i++) {
            for (const s of activeSubjects) {
                if (i < s.topics.length)
                    interleaved.push(s.topics[i]);
            }
        }
        topics = interleaved;
    }
    else {
        topics = activeSubjects.flatMap((s) => s.topics);
    }
    return {
        student: context,
        subjects: activeSubjects,
        topics,
    };
}
export function resolveRequestedTopicFromCurriculum(curriculum, params) {
    const requestedSubject = normalizeSubjectName(params.subject || params.buildingId) || params.subject || 'Mathematics';
    // 1. Exact topicId / subtopicId match in resolved student curriculum
    if (params.topicId || params.subtopicId) {
        for (const t of curriculum.topics) {
            if (params.subtopicId) {
                const sub = t.subtopics.find((s) => s.id === params.subtopicId);
                if (sub) {
                    return {
                        subject: t.subject,
                        topicName: t.name,
                        subtopicName: sub.name,
                        topicId: t.id,
                        subtopicId: sub.id,
                        topicDescription: sub.description || t.description,
                    };
                }
            }
            if (params.topicId && t.id === params.topicId) {
                const firstSub = t.subtopics[0];
                return {
                    subject: t.subject,
                    topicName: t.name,
                    subtopicName: firstSub?.name,
                    topicId: t.id,
                    subtopicId: firstSub?.id,
                    topicDescription: firstSub?.description || t.description,
                };
            }
        }
    }
    // 2. Match by topic/building name inside the student's class+board topics for that subject
    const subjectTopics = curriculum.topics.filter((t) => t.subject.toLowerCase() === requestedSubject.toLowerCase() ||
        t.subject.toLowerCase().includes(requestedSubject.toLowerCase()) ||
        requestedSubject.toLowerCase().includes(t.subject.toLowerCase()));
    const candidateTopics = subjectTopics.length > 0 ? subjectTopics : curriculum.topics;
    const searchTokens = `${params.topic || ''} ${params.buildingName || ''} ${params.buildingId || ''}`
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((w) => w.length >= 3 && !['sanctum', 'tower', 'hall', 'chamber', 'vault', 'spire', 'castle', 'gate'].includes(w));
    let bestTopic = candidateTopics[0];
    let bestScore = -1;
    for (const t of candidateTopics) {
        const hay = `${t.name} ${t.description} ${t.subtopics.map((s) => s.name).join(' ')}`.toLowerCase();
        let score = 0;
        for (const tok of searchTokens) {
            if (hay.includes(tok))
                score++;
        }
        if (score > bestScore) {
            bestScore = score;
            bestTopic = t;
        }
    }
    if (bestTopic) {
        const sub = bestTopic.subtopics[0];
        return {
            subject: bestTopic.subject,
            topicName: bestTopic.name,
            subtopicName: sub?.name,
            topicId: bestTopic.id,
            subtopicId: sub?.id,
            topicDescription: sub?.description || bestTopic.description,
        };
    }
    return {
        subject: requestedSubject,
        topicName: params.topic || params.buildingName || `${requestedSubject} Core Concepts`,
        topicDescription: `${curriculum.student.board} ${curriculum.student.grade} ${requestedSubject}`,
    };
}
