// =============================================================================
//  JEDINÉ MÍSTO, KDE SE DEFINUJÍ POLE FORMULÁŘE (Mission Camp 2026 Schéma).
//  Změna zde se automaticky projeví ve formuláři, adminu, Google Sheets,
//  exportech i zálohách. Nové pole = přidej objekt; DB sloupec se doplní sám.
// =============================================================================

export const GROUPS = {
  personal: 'Osobní údaje',
  address: 'Adresa',
  casd: 'Církev (CASD)',
  event: 'Účast a skupina',
  merch: 'Tričko',
  catering: 'Strava a jídelníček',
  accommodation: 'Ubytování',
  groups: 'Skupinky',
  workshops: 'Workshopy (Bloky 1–9)',
  volunteer: 'Dobrovolnictví a podpora',
  discounts: 'Tým a slevy',
  finance: 'Finance a platby',
  emergency: 'Nouzový kontakt',
  other: 'Ostatní a vzkazy',
};

export const WORKSHOPS = {
  ws_block1: [
    'Jak přijmout Ducha svatého ve svém osobním životě (křest Duchem) - Jan Majer',
    'Síla biblického příběhu - Jana Polehna',
    'Ako slúžiť na sociálnych sieťach - Oliver Krajčovič',
    'Co mi brání rozvíjet vztah s Bohem? - Dan Kašlík',
    'Kniha - Proč je čtení důležité? - Sebastian Naumann',
    'U paty kříže: Jak přivádět lidi k rozhodnutí - Jan Harry Cabungcal',
    'Jak funguje církev - Justin Kim',
    'Zapni kompas - Směr misie - Tomáš Špác',
  ],
  ws_block2: [
    'Jak přijmout Ducha svatého ve svém osobním životě (křest Duchem) - Jan Majer',
    'Tvůj příběh: Jedinečný jako otisk tvého prstu - Jana Polehna',
    'AI ako osobný asistent pre prácu aj život - Oliver Krajčovič',
    'Co mi brání rozvíjet vztah s Bohem? - Dan Kašlík',
    'Škola hrou - Lukáš Jureček',
    'Proměňující síla neurovědy zakotvená v Písmu - Jan Harry Cabungcal',
    'Učednictví - Justin Kim',
  ],
  ws_block3: [
    'Proč to pořád odkládám? - Jan Soviš',
    'Evangelizační spirála aneb jak být aktivní ve svém sboře, část 1 - Leona Jiráňová',
    'Od úzkosti k důvěře. Jak přestat tlačit a začít dýchat. - Peter Čík',
    'Co mi brání rozvíjet vztah s Bohem? - Dan Kašlík',
    'Jak funguje církev - Justin Kim',
    'Vytvoř radost - Eliška Miklicová',
    'REBELution 1.část - Joakim Hjortland',
  ],
  ws_block4: [
    'Vidění v Otsego (1863) - zdravotní reforma - René Bil',
    'Evangelizační spirála aneb jak být aktivní ve svém sboře, část 2 - Leona Jiráňová',
    'Jak vystoupit z komfortní zóny - Miroslav Šipka',
    'Škola hrou - Lukáš Jureček',
    'Adventisté a nacistické Německo - poučení z dějin - Vítězslav Chán',
    'Učednictví - Justin Kim',
  ],
  ws_block5: [
    'Zdravotní reforma a trojandělské poselství - René Bil',
    'Falošní proroci a Kristovia 2 - Marek Majtán-Černák',
    'Nejlepší volby životního stylu pro navázání vztahu s Bohem - Gražyna Kelemenová',
    'Od úzkosti k důvěřě. Jak přestat tlačit a začít dýchat. - Peter Čík',
    'Na tomto světě, ale ne z tohoto světa, Jak? - Jan Harry Cabungcal',
    'Kniha - proč je čtení důležité - Sebastian Naumann',
    'EGW pro 21. století - Vítězslav Chán',
    'Chci se pokřtít. Ale ne do církve. - Daniel Huvar',
    'Naděje z papíru - Anička Žůrková',
  ],
  ws_block6: [
    'Křesťan vs. povzbuzující prostředky a narkotika - René Bil',
    'Evangelizační spirála aneb jak být aktivní ve svém sboře, část 1 - Leona Jiráňová',
    'Co mi brání rozvíjet vztah s Bohem? - Dan Kašlík',
    'Jak vyzrát na svoje geny? - Pavel Kostečka',
    'Láska je víc než jen pocit - A+T Malafovi',
    'Misijní školy na škále - Jakub Filípek',
    'U paty kříže: Jak přivádět lidi k rozhodnutí - Jan Harry Cabungcal',
    'Ezoterika / okultismus – jak nad tím jako Adventisté přemýšlíme? - Daniel Gomola',
    'Hero on a mission - Ester Poláková',
  ],
  ws_block7: [
    'Proč to pořád odkládám? - Jan Soviš',
    'Evangelizační spirála aneb jak být aktivní ve svém sboře, část 2 - Leona Jiráňová',
    'Dědičnost a zdravý životní styl - Pavel Kostečka',
    'Jiní, ale ne horší: o lidech se speciálními potřebami mezi námi a kolem nás - Josef Slowík',
    'Ezoterika / okultismus – jak nad tím jako Adventisté přemýšlíme? - Daniel Gomola',
    'Proměňující síla neurovědy zakotvená v Písmu - Jan Harry Cabungcal',
    'How to connect with Czech people - an outsiders perpsective - Rachel Novotná',
  ],
  ws_block8: [
    'Co mi brání rozvíjet vztah s Bohem? - Dan Kašlík',
    'Nezapomenu, ale... - David Kogut',
    'Jak vyzrát na svoje geny? - Pavel Kostečka',
    'Láska je více než jen pocit - A+T Malafovi',
    'Jak být s lidmi v těžkých životních situacích - Filip Fürst',
    'Jiní, ale ne horší: o lidech se speciálními potřebami mezi námi a kolem nás - Josef Slowík',
    '1844, dějiny, matematika a evangelium - Oldřich Svoboda',
    'Hero on a mission - Ester Poláková',
    'The bush is burning again 1.část - Joakim Hjortland',
  ],
  ws_block9: [
    'Co mi brání rozvíjet vztah s Bohem? - Dan Kašlík',
    'Dědičnost a zdravý životní styl - Pavel Kostečka',
    'Misijní školy na škále - Jakub Filípek',
    'Lev a Beránek: evangelium v knize Zjevení - Oldřich Svoboda',
    'The bush is burning again 2.část - Joakim Hjortland',
    'Proč (ne)dat život Bohu do rukou - Pavel Novotný',
  ],
};

const HOUSES = [
  'Domov mládeže – SŠ prof. Zdeňka Matějčka',
  'Hotel Rada',
  'Sbory - ženy',
  'Sbory',
  'Vlastní ubytování',
  'Nepotřebuji ubytování',
];

export const ACCOMMODATION_CONFIG = [
  {
    id: 'matejcka',
    name: 'Domov mládeže – SŠ prof. Zdeňka Matějčka',
    shortName: 'DM Matějčka',
    subtitle: 'Internát pro účastníky',
    priceCzk: 1700,
    priceEur: 68,
    rooms: [
      'Pokoj - 01', 'Pokoj - 02', 'Pokoj - 03', 'Pokoj - 04', 'Pokoj - 05',
      'Pokoj - 06', 'Pokoj - 07', 'Pokoj - 08', 'Pokoj - 09', 'Pokoj - 10',
      'Pokoj - 11', 'Pokoj - 12', 'Pokoj - 13', 'Pokoj - 14', 'Pokoj - 15',
      'Pokoj - 16', 'Pokoj - 17', 'Pokoj - 18', 'Pokoj - 19', 'Pokoj - 20',
      'Pokoj - 21', 'Pokoj - 22', 'Pokoj - 23', 'Pokoj - 24', 'Pokoj - 25',
      'Pokoj - 26', 'Pokoj - 29', 'Pokoj - 30', 'Pokoj - 31', 'Pokoj - 32',
      'Pokoj - 33', 'Pokoj - 36', 'Pokoj - 37', 'Pokoj - 38'
    ].map((name) => ({ name, bedsCount: 3, priceCzk: 1700, priceEur: 68 }))
  },
  {
    id: 'rada',
    name: 'Hotel Rada',
    shortName: 'Hotel Rada',
    subtitle: 'Pokoje pro účastníky',
    priceCzk: 1700,
    priceEur: 68,
    rooms: Array.from({ length: 19 }, (_, i) => {
      const num = String(i + 1).padStart(2, '0');
      return { name: `Pokoj ${num}`, bedsCount: 2, priceCzk: 1700, priceEur: 68 };
    })
  },
  {
    id: 'sbory_zeny',
    name: 'Sbory - ženy',
    shortName: 'Sbory (ženy)',
    subtitle: 'Nocleh ve sboru – pouze ženy',
    priceCzk: 800,
    priceEur: 32,
    rooms: [
      {
        name: 'Ostrava-Zábřeh',
        badge: 'POUZE ŽENY',
        badgeColor: '#e53935',
        bedsCount: 30,
        priceCzk: 800,
        priceEur: 32,
      }
    ]
  },
  {
    id: 'sbory',
    name: 'Sbory',
    shortName: 'Sbory (ostatní)',
    subtitle: 'Nocleh ve sboru – rodiny a muži',
    priceCzk: 800,
    priceEur: 32,
    rooms: [
      {
        name: 'Dětmarovice',
        badge: 'VYHRAZENO PRO RODINY',
        badgeColor: '#5e35b1',
        bedsCount: 15,
        priceCzk: 720,
        priceEur: 28.8,
      },
      {
        name: 'Ostrava-Svinov',
        badge: 'POUZE MUŽI',
        badgeColor: '#039be5',
        bedsCount: 30,
        priceCzk: 800,
        priceEur: 32,
      }
    ]
  },
  {
    id: 'vlastni',
    name: 'Vlastní ubytování',
    shortName: 'Vlastní ubytování',
    subtitle: 'Pokud máš vlastní ubytování, zvol tuto možnost',
    priceCzk: 0,
    priceEur: 0,
    unlimited: true,
    rooms: [
      {
        name: 'Vlastní ubytování',
        bedsCount: 150,
        priceCzk: 0,
        priceEur: 0,
      }
    ]
  },
  {
    id: 'nepotrebuji',
    name: 'Nepotřebuji ubytování',
    shortName: 'Nepotřebuji ubytování',
    subtitle: 'Přijedu na otočku nebo nepotřebuji lůžko',
    priceCzk: 0,
    priceEur: 0,
    unlimited: true,
    rooms: [
      {
        name: 'Bez ubytování',
        bedsCount: 200,
        priceCzk: 0,
        priceEur: 0,
      }
    ]
  }
];

/**
 * Základní sada polí pro Mission Camp 2026.
 */
export const BASE_FIELDS = [
  // --- Osobní údaje ---
  { key: 'first_name', label: 'Jméno', type: 'text', required: true, group: 'personal', max: 60 },
  { key: 'last_name', label: 'Příjmení', type: 'text', required: true, group: 'personal', max: 60 },
  { key: 'email', label: 'E-mail', type: 'email', required: true, group: 'personal', max: 120, placeholder: 'jan.novak@email.cz' },
  { key: 'phone', label: 'Telefonní číslo', type: 'tel', required: false, group: 'personal', placeholder: '+420 777 123 456' },
  { key: 'parent_phone', label: 'Tel. zákonného zástupce (<18 let)', type: 'tel', required: false, group: 'personal', placeholder: '+420 777 123 456' },
  { key: 'birth_date', label: 'Datum narození', type: 'date', required: false, group: 'personal', sensitive: true },
  { key: 'gender', label: 'Pohlaví', type: 'select', required: false, group: 'personal', options: ['Muž', 'Žena'] },
  // Jazyk karty /kiosk (CS/EN); ve výchozím stavu vypnuté, zapíná se ve Form Studiu.
  { key: 'preferred_lang', label: 'Preferovaný jazyk / Preferred language', type: 'select', required: false, group: 'personal', options: ['Čeština', 'English'], defaultEnabled: false },

  // --- Adresa ---
  { key: 'street', label: 'Ulice', type: 'text', required: false, group: 'address', max: 100 },
  { key: 'street_number', label: 'Číslo popisné', type: 'text', required: false, group: 'address', max: 30 },
  { key: 'city', label: 'Obec / Město', type: 'text', required: false, group: 'address', max: 60 },
  { key: 'zip', label: 'PSČ', type: 'zip', required: false, group: 'address', placeholder: '110 00' },
  { key: 'country', label: 'Stát', type: 'text', required: false, group: 'address', max: 50, placeholder: 'Česká republika' },

  // --- Církev CASD ---
  { key: 'church_association', label: 'Sdružení CASD', type: 'select', required: false, group: 'casd', options: ['MSS (Moravskoslezské)', 'ČS (České)', 'SZ (Slovenské)', 'Jiné'] },
  { key: 'church_congregation', label: 'Sbor CASD', type: 'text', required: false, group: 'casd', max: 100 },

  // --- Účast a skupina ---
  { key: 'participant_group', label: 'Do jaké skupiny patříš?', type: 'select', required: false, group: 'event', options: ['Jsem účastník MC (přijedu na celou dobu)', 'Jsem lektor workshopu (přijedu na omezenou dobu)', 'Přijedu jen na sobotu'] },
  { key: 'ticket_type', label: 'Typ vstupenky', type: 'select', required: false, group: 'event', options: ['Standard', 'Student', 'VIP', 'Lektor', 'Sobotár'] },

  // --- Tričko ---
  { key: 'tshirt_wanted', label: 'Máš zájem o tričko?', type: 'select', required: false, group: 'merch', options: ['Ano', 'Ne'] },
  { key: 'tshirt_size', label: 'Velikost trička', type: 'select', required: false, group: 'merch', options: ['XS', 'S', 'M', 'L', 'XL', 'XXL'], catalogSource: { catalog: 'tshirts', column: 'size' } },
  { key: 'tshirt_color', label: 'Barva trička', type: 'select', required: false, group: 'merch', options: ['Zelené', 'Bílé'], catalogSource: { catalog: 'tshirts', column: 'color' } },

  // --- Strava a jídelníček ---
  { key: 'diet', label: 'Strava', type: 'select', required: false, group: 'catering', options: ['Vegetariánská/Veganská', 'Bez omezení', 'Bezlepková'], catalogSource: { catalog: 'diets' } },
  { key: 'meals', label: 'Objednaná jídla', type: 'text', required: false, group: 'catering' },
  { key: 'lunch_friday', label: 'Oběd pátek', type: 'select', required: false, group: 'catering', options: ['Mac and cheese', 'Švédské kuličky, bramborová kaše, hrášek'] },
  { key: 'lunch_sunday', label: 'Oběd Neděle', type: 'select', required: false, group: 'catering', options: ['Irský stew (bramborový guláš)', 'Lasagne s boloňskou omáčkou, salát'] },
  { key: 'sobotar_meals', label: 'Strava - sobotár', type: 'text', required: false, group: 'catering' },

  // --- Ubytování ---
  { key: 'accommodation', label: 'Ubytování', type: 'bool', group: 'accommodation', formLabel: 'Mám zájem o ubytování' },
  { key: 'accommodation_house', label: 'Ubytovací objekt', type: 'select', required: false, group: 'accommodation', options: HOUSES, catalogSource: { catalog: 'houses' } },
  { key: 'accommodation_bed', label: 'Vybraný pokoj / postel', type: 'text', required: false, group: 'accommodation', max: 80 },
  { key: 'stay_dates', label: 'Termín rezervace (příjezd a odjezd)', type: 'text', required: false, group: 'accommodation', max: 50 },

  // --- Skupinky ---
  { key: 'small_group_pref', label: 'Malé skupinky', type: 'select', required: false, group: 'groups', options: ['Ano - skupinku si vyberu sám', 'Ano - chci být náhodně přiřazen', 'Ne'] },
  { key: 'small_group_leader', label: 'Vedoucí/moderátor skupinky', type: 'select', required: false, group: 'groups', options: ['Ano', 'Ne'] },

  // --- Workshopy ---
  { key: 'workshop_group', label: 'Skupina workshopů', type: 'select', required: false, group: 'workshops', options: ['Skupina 1', 'Skupina 2', 'Jsem organizátor (CORE team)'] },
  { key: 'stay_afternoon_saturday', label: 'Zůstává na sobotní odpoledne?', type: 'select', required: false, group: 'workshops', options: ['Ano', 'Ne'] },
  { key: 'ws_block1', label: 'Pátek dopoledne 1. část (BLOK1)', type: 'select', required: false, group: 'workshops', options: WORKSHOPS.ws_block1, catalogSource: { catalog: 'workshop_terms', filter: { block: 'BLOK1' } } },
  { key: 'ws_block2', label: 'Pátek dopoledne 2. část (BLOK2)', type: 'select', required: false, group: 'workshops', options: WORKSHOPS.ws_block2, catalogSource: { catalog: 'workshop_terms', filter: { block: 'BLOK2' } } },
  { key: 'ws_block3', label: 'Pátek odpoledne 1. část (BLOK3)', type: 'select', required: false, group: 'workshops', options: WORKSHOPS.ws_block3, catalogSource: { catalog: 'workshop_terms', filter: { block: 'BLOK3' } } },
  { key: 'ws_block4', label: 'Pátek odpoledne 2. část (BLOK4)', type: 'select', required: false, group: 'workshops', options: WORKSHOPS.ws_block4, catalogSource: { catalog: 'workshop_terms', filter: { block: 'BLOK4' } } },
  { key: 'ws_block5', label: 'Sobota odpoledne (BLOK5)', type: 'select', required: false, group: 'workshops', options: WORKSHOPS.ws_block5, catalogSource: { catalog: 'workshop_terms', filter: { block: 'BLOK5' } } },
  { key: 'ws_block6', label: 'Neděle dopoledne 1. část (BLOK6)', type: 'select', required: false, group: 'workshops', options: WORKSHOPS.ws_block6, catalogSource: { catalog: 'workshop_terms', filter: { block: 'BLOK6' } } },
  { key: 'ws_block7', label: 'Neděle dopoledne 2. část (BLOK7)', type: 'select', required: false, group: 'workshops', options: WORKSHOPS.ws_block7, catalogSource: { catalog: 'workshop_terms', filter: { block: 'BLOK7' } } },
  { key: 'ws_block8', label: 'Neděle odpoledne 1. část (BLOK8)', type: 'select', required: false, group: 'workshops', options: WORKSHOPS.ws_block8, catalogSource: { catalog: 'workshop_terms', filter: { block: 'BLOK8' } } },
  { key: 'ws_block9', label: 'Neděle odpoledne 2. část (BLOK9)', type: 'select', required: false, group: 'workshops', options: WORKSHOPS.ws_block9, catalogSource: { catalog: 'workshop_terms', filter: { block: 'BLOK9' } } },

  // --- Dobrovolnictví a podpora ---
  { key: 'volunteer_areas', label: 'Oblast pomoci', type: 'text', required: false, group: 'volunteer' },
  { key: 'sponsor_support', label: 'Finanční podpora ostatních', type: 'select', required: false, group: 'volunteer', options: ['Ano, 1-2 lidem', 'Ano, 3-4 lidem', 'Ano, 5-6 lidem', 'Upřednostňuji osobní domluvu', 'Ne'] },
  { key: 'hall_donation', label: 'Příspěvek na provoz haly', type: 'select', required: false, group: 'volunteer', options: ['0 Kč', '100 Kč', '200 Kč', '500 Kč', '1000 Kč'] },
  { key: 'translation_needed', label: 'Překlad programu', type: 'select', required: false, group: 'volunteer', options: ['Ne díky', 'Ano, do angličtiny'] },

  // --- Tým a slevy ---
  { key: 'is_team_or_workshop', label: 'Součást týmu nebo workshop?', type: 'select', required: false, group: 'discounts', options: ['Ano', 'Ne'] },
  { key: 'team_role', label: 'Tým se slevou', type: 'select', required: false, group: 'discounts', options: ['Core team (-100%)', 'Baseman (-100%)', 'Technický tým, zvukař (-100%)', 'MC Speciál (-100%)', 'Kapela (-50%)', 'Misijní tým (-200 Kč)', 'Komunikační tým (-200 Kč)', 'Duchovní tým (-200 Kč)', 'Programový tým (-200 Kč)', 'RealParťák tým (-200 Kč)', 'Organizační tým (-200 Kč)', 'Social-designer tým (-200 Kč)', 'Mám workshop (-200 Kč)', 'Žádný'] },
  { key: 'team_role_desc', label: 'Role v týmu', type: 'text', required: false, group: 'discounts', max: 120 },
  { key: 'discounts', label: 'Kombinovatelné slevy', type: 'text', required: false, group: 'discounts' },
  { key: 'promoter_name', label: 'Jméno pozvaného nováčka (propagátor)', type: 'text', required: false, group: 'discounts', max: 120 },
  // Sourozenecká sleva (#200): ve výchozím stavu vypnutá, zapíná se ve Form Studiu; výši určuje pravidlo formuláře.
  { key: 'sibling_discount', label: 'Sourozenecká sleva', type: 'bool', group: 'discounts', defaultEnabled: false, formLabel: 'Uplatňuji sourozeneckou slevu (sourozenec už je na akci přihlášený)' },
  { key: 'sibling_first_name', label: 'Jméno sourozence', type: 'text', required: false, group: 'discounts', max: 80, defaultEnabled: false },
  { key: 'sibling_last_name', label: 'Příjmení sourozence', type: 'text', required: false, group: 'discounts', max: 80, defaultEnabled: false },
  // Slevy z ceníku ročníku (#243): výši určuje Ceník v Číselníkách, pole se zapínají ve Form Studiu.
  { key: 'is_student', label: 'Student', type: 'bool', group: 'discounts', defaultEnabled: false, formLabel: 'Jsem student (studentská sleva)' },
  { key: 'first_time', label: 'Nový účastník', type: 'bool', group: 'discounts', defaultEnabled: false, formLabel: 'Na Mission Campu jsem poprvé (sleva pro nové účastníky)' },

  // --- Finance a platby ---
  { key: 'total_price', label: 'Celková částka (Kč)', type: 'text', required: false, group: 'finance' },
  { key: 'payment_status', label: 'Stav platby', type: 'select', required: false, group: 'finance', options: ['Zaplaceno', 'Čeká na platbu', 'Nedoplatek', 'Přeplatek'] },
  { key: 'variable_symbol', label: 'Variabilní symbol', type: 'text', required: false, group: 'finance' },

  // --- Doplňková pole pro kompatibilitu ---
  { key: 'transport', label: 'Doprava', type: 'select', required: false, group: 'personal', options: ['Auto', 'Vlak', 'Autobus', 'Jiné'] },
  { key: 'emergency_name', label: 'Nouzový kontakt – jméno', type: 'text', required: false, group: 'emergency', max: 120 },
  { key: 'emergency_phone', label: 'Nouzový kontakt – telefon', type: 'tel', required: false, group: 'emergency' },
  { key: 'photo_consent', label: 'Souhlas s focením', type: 'bool', group: 'other', formLabel: 'Souhlasím s pořizováním fotografií a videa během akce' },
  { key: 'allergies', label: 'Alergie a zdravotní omezení', type: 'textarea', required: false, group: 'catering', max: 500, sensitive: true },

  // --- Závěr ---
  { key: 'referral_source', label: 'Jak ses o MC dozvěděl?', type: 'select', required: false, group: 'other', options: ['Jezdím na MC už dlouho', 'Od kamaráda/rodina', 'Ze sociálních sítí', 'Viděl jsem plakát ve sboru', 'Jiné'] },
  { key: 'referral', label: 'Dozvěděl se od', type: 'select', required: false, group: 'other', options: ['Sociální sítě', 'Od přátel', 'Web', 'Newsletter', 'Škola / práce', 'Plakát', 'Jiné'] },
  { key: 'feedback_note', label: 'Vzkaz organizátorům', type: 'textarea', required: false, group: 'other', max: 1000 },
];

export const FIELDS = [...BASE_FIELDS];

/**
 * Původní ruční seznamy polí napojených na číselník (catalogSource).
 * FIELDS se nemutuje; živé možnosti se počítají per formulář přes catalogState.
 */
export const STATIC_OPTIONS = Object.freeze(Object.fromEntries(
  BASE_FIELDS.filter((f) => f.catalogSource).map((f) => [f.key, Object.freeze([...f.options])]),
));

/**
 * Vrátí efektivní zdroj číselníku pro pole a formulářový přepis.
 * @param {{ catalogSource?: { catalog: string, column?: string, filter?: object } | null }} field
 * @param {{ catalogSource?: { catalog: string, column?: string, filter?: object } | null, optionsSource?: string } | null} [override]
 */
function resolveActiveCatalogSource(field, override = null) {
  if (override?.optionsSource === 'manual') return null;
  return override?.catalogSource !== undefined ? (override.catalogSource || null) : (field?.catalogSource || null);
}

/**
 * Možnosti pole pro konkrétní formulář. Pokud je předán `catalogState` se zapnutým
 * `live` režimem a pole má aktivní `catalogSource` (a není přepnuto na `manual`),
 * vrací možnosti z `catalogState.fieldOptions[field.key]`.
 * @param {{ key: string, options?: string[], manualOptions?: string[], catalogSource?: object|null, optionsFromCatalog?: boolean }} field
 * @param {{ options?: string[], optionsSource?: string, catalogSource?: object|null } | null} [override] položka fieldsConfig
 * @param {{ live?: boolean, fieldOptions?: Record<string, { options: string[], aliases: Record<string, string>|null }> } | null} [catalogState]
 */
export function resolveFieldOptions(field, override = null, catalogState = null) {
  const manual = override?.optionsSource === 'manual';
  const activeCatalogSource = resolveActiveCatalogSource(field, override);
  if (catalogState) {
    if (catalogState.live && activeCatalogSource && !manual && catalogState.fieldOptions?.[field.key]) {
      return catalogState.fieldOptions[field.key].options;
    }
    if (Array.isArray(override?.options)) return override.options;
    return [...(STATIC_OPTIONS[field.key] || field.manualOptions || field.options || [])];
  }
  if (field.optionsFromCatalog && !manual) return field.options || [];
  if (Array.isArray(override?.options)) return override.options;
  return field.optionsFromCatalog ? [...(STATIC_OPTIONS[field.key] || field.manualOptions || [])] : (field.options || []);
}

/**
 * Sestaví efektivní definici pole pro konkrétní formulář (`required`, `type`, `options`,
 * `optionsFromCatalog`, `optionAliases`, `catalogSource`) bez mutace globálního `FIELDS`.
 * @param {object} field
 * @param {object|null} [override=null]
 * @param {object|null} [catalogState=null]
 */
export function buildEffectiveField(field, override = null, catalogState = null) {
  const manual = override?.optionsSource === 'manual';
  const activeCatalogSource = resolveActiveCatalogSource(field, override);
  const entry = catalogState?.live && activeCatalogSource && !manual
    ? (catalogState.fieldOptions?.[field.key] || null)
    : null;
  const optionsFromCatalog = catalogState
    ? !!entry
    : (!!field.optionsFromCatalog && !manual);
  return {
    ...field,
    required: override && override.required !== undefined ? !!override.required : !!field.required,
    type: override && override.type && String(override.type).trim() ? String(override.type).trim() : field.type,
    options: resolveFieldOptions(field, override, catalogState),
    optionsFromCatalog,
    optionAliases: entry ? entry.aliases : (catalogState ? null : (field.optionAliases || null)),
    catalogSource: activeCatalogSource,
  };
}

/**
 * Vlastní otázka, kterou daný formulář (ročník) nepoužívá (#196). Systémová pole se tímto neskrývají.
 * @param {{ isCustom?: boolean }|null} field
 * @param {{ deleted?: boolean }|null} [override=null] položka fieldsConfig formuláře
 * @returns {boolean}
 */
export function isCustomFieldHiddenInForm(field, override = null) {
  return !!field?.isCustom && !!override?.deleted;
}

/**
 * Sloupce pro konkrétní formulář: vynechá vlastní otázky, které formulář nepoužívá (#196).
 * @template {{ key: string, isCustom?: boolean }} T
 * @param {T[]} columns
 * @param {Record<string, object>|null} [fieldsConfig=null]
 * @returns {T[]}
 */
export function columnsForForm(columns, fieldsConfig = null) {
  const cfg = fieldsConfig || {};
  return columns.filter((c) => !isCustomFieldHiddenInForm(c, cfg[c.key]));
}

/** Systémové sloupce (nejsou ve formuláři jako běžná pole). */
export const SYSTEM_COLUMNS = {
  created_at: { key: 'created_at', label: 'Vytvořeno', type: 'datetime', readonly: true, system: true },
  gdpr_consent: { key: 'gdpr_consent', label: 'Souhlas GDPR', type: 'bool', readonly: true, system: true },
};

/** Všechny sloupce, na které lze přidělovat oprávnění (ID je viditelné vždy). */
export const COLUMNS = [SYSTEM_COLUMNS.created_at, ...FIELDS, SYSTEM_COLUMNS.gdpr_consent];

export const COLUMN_BY_KEY = Object.fromEntries(COLUMNS.map((c) => [c.key, c]));
export const COLUMN_KEYS = COLUMNS.map((c) => c.key);

const WORKSHOP_VAR_SUFFIXES = [
  'lektor', 'lecturer', 'mistnost', 'room', 'kde', 'location', 'cas', 'time', 'popisek', 'label', 'co_s_sebou', 'bring',
];

/** Klíče, které nesmí dostat vlastní otázka – přepsaly by řídicí nebo dopočítanou hodnotu přihlášky (#357). */
export const RESERVED_FIELD_KEYS = new Set([
  // Tělo přihlášky mimo definice polí (honeypot, cílový ročník, souhlas) a obal požadavku v adminu
  'website', 'slug', 'form_id', 'formid', 'gdpr_consent', 'data',
  // Systémové a provozní sloupce tabulky registrations + provozní pole auditu
  'id', 'seq_id', 'created_at', 'updated_at', 'internal_note', 'nfc_uid', 'checked_in_at', 'tshirt_picked_up_at',
  'kiosk_message', 'kiosk_meal', 'payment_status_auto',
  // Dopočítané hodnoty v tabulce a kartě registrace
  'payment_color', 'email_count', 'email_preview', 'email_history', 'live_mail_count', 'live_mail_preview',
  'live_mail_history', 'has_nfc', 'sibling_warning',
  // Dopočítané hodnoty kiosku
  'form_title', 'form_event_start', 'form_event_end', 'is_checked_in', 'tshirt_picked_up', 'event_days', 'quick_links',
  'live_messages', 'live_message_count', 'workshop_details',
  // Proměnné e-mailových šablon
  'amount', 'paid_amount', 'amount_due', 'overpayment', 'payments_as_of', 'account_number', 'bank_account', 'event_name', 'qr_code',
  ...Object.keys(WORKSHOPS).flatMap((block) => WORKSHOP_VAR_SUFFIXES.map((suffix) => `${block}_${suffix}`)),
  // Vestavěné názvy JavaScriptu a HTML formuláře (`form.elements[klíč]`, `form.reset()`)
  'constructor', 'elements', 'reset', 'length', 'item',
]);

/**
 * Propíše vlastní pole z DB do živých kolekcí FIELDS, COLUMNS, COLUMN_BY_KEY a COLUMN_KEYS.
 */
export function syncCustomFields(customRows = []) {
  const customFormatted = customRows.map((r) => {
    let opts = [];
    try {
      opts = typeof r.options === 'string' ? JSON.parse(r.options || '[]') : (r.options || []);
    } catch {}
    let catalogSource = null;
    try {
      const parsed = typeof r.catalog_source === 'string'
        ? (r.catalog_source.trim() ? JSON.parse(r.catalog_source) : null)
        : r.catalog_source;
      if (parsed && typeof parsed === 'object' && parsed.catalog) {
        catalogSource = {
          catalog: String(parsed.catalog),
          ...(parsed.column ? { column: String(parsed.column) } : {}),
        };
      }
    } catch {}
    const manualOptions = Array.isArray(opts) ? [...opts] : [];
    return {
      key: r.key,
      label: r.label,
      type: r.type || 'text',
      required: !!r.required,
      group: r.group_name || r.group || 'other',
      options: Array.isArray(opts) ? [...opts] : [],
      manualOptions,
      ...(catalogSource ? { catalogSource } : {}),
      placeholder: r.placeholder || '',
      formLabel: r.form_label || r.label,
      sensitive: !!r.sensitive,
      isCustom: true,
    };
  });

  FIELDS.length = 0;
  FIELDS.push(...BASE_FIELDS, ...customFormatted);

  COLUMNS.length = 0;
  COLUMNS.push(SYSTEM_COLUMNS.created_at, ...FIELDS, SYSTEM_COLUMNS.gdpr_consent);

  for (const k of Object.keys(COLUMN_BY_KEY)) delete COLUMN_BY_KEY[k];
  for (const c of COLUMNS) COLUMN_BY_KEY[c.key] = c;

  COLUMN_KEYS.length = 0;
  COLUMN_KEYS.push(...COLUMNS.map((c) => c.key));
}
