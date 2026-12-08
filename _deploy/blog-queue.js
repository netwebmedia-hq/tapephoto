#!/usr/bin/env node
// _deploy/blog-queue.js
// Escribe artículos en español de fotografía comercial e inmobiliaria para tapephoto.com en
// _deploy/posts-queue/*.json using the Claude API. Drained by
// _deploy/blog-publish.js (1/day cadence — see publish-blogs.yml).
//
// Usage:
//   node _deploy/blog-queue.js                # add up to COUNT_DEFAULT posts
//   node _deploy/blog-queue.js --count 4
//
// Requires: CLAUDE_CODE_OAUTH_TOKEN (Claude subscription) or ANTHROPIC_API_KEY
//
// Topic space is combinatorial but deliberately small: 10 subjects x 5 angles
// = 50 unique articles, ~7 weeks at 1/day. When it runs dry the script says so
// loudly instead of repeating itself — extend SUBJECTS/ANGLES then, not before.

const fs = require('fs');
const path = require('path');
const { callClaude, claudeConfigured } = require('./lib/claude-call.js');
const { withHumanizeRules } = require('./lib/humanize-rules.js');

process.chdir(path.join(__dirname, '..'));

const QUEUE_DIR = path.join('_deploy', 'posts-queue');
const PUBLISHED_DIR = path.join(QUEUE_DIR, '_published');
const MODEL = 'claude-haiku-4-5-20251001';
const COUNT_DEFAULT = 10;          // weekly refill vs ~7/week drain = small buffer
const MIN_WORDS = 750;             // hard floor; the prompt aims for ~1100
const MAX_ATTEMPTS = 3;            // retries per topic on invalid/short output
// Currency amounts and payment terms; generic words like "precio" or "gratis" stay allowed.
const PRICE_RE = /\$\s?\d|\b(CLP|USD|UF)\b|\d[\d.,]*\s*(mil\s+pesos|pesos|lucas|d[oó]lares)|\bpago por adelantado\b|\b(sin|con) anticipo\b|\babono (del|de un)\b/i;
const REQUEST_TIMEOUT_MS = 180000;

// ─── CLI ─────────────────────────────────────────────────────────────────────
const args = process.argv.slice(2);
const argVal = (flag) => { const i = args.indexOf(flag); return i === -1 ? null : args[i + 1]; };
const COUNT = parseInt(argVal('--count') || COUNT_DEFAULT, 10);

// ─── Topic space — the exact matrix from the portfolio rollout brief ─────────

/* El espacio temático sigue lo que TapePhoto realmente vende (Carlos, 2026-07-10):
   fotografía comercial e inmobiliaria en La Serena y Coquimbo — no fotografía
   analógica. Cada sujeto mapea a una página de servicio real del sitio, así que
   cada artículo tiene un destino comercial natural en vez de un CTA genérico. */
const SUBJECTS = [
  { key: 'fotografia-inmobiliaria', prompt: 'fotografía inmobiliaria para vender o arrendar propiedades',        tag: 'Inmobiliaria' },
  { key: 'fotos-para-portales',     prompt: 'preparar las fotos de una propiedad para los portales inmobiliarios', tag: 'Inmobiliaria' },
  { key: 'drone-inmobiliario',      prompt: 'fotografía aérea con drone aplicada a propiedades y terrenos',      tag: 'Drone' },
  { key: 'fotografia-empresas',     prompt: 'fotografía corporativa y de equipo para empresas',                  tag: 'Empresas' },
  { key: 'fotos-de-producto',       prompt: 'fotografía de producto para negocios locales',                      tag: 'Empresas' },
  { key: 'retrato-corporativo',     prompt: 'retratos corporativos y fotos de perfil profesional',               tag: 'Empresas' },
  { key: 'fotografia-hoteles',      prompt: 'fotografía para hoteles, cabañas y alojamientos turísticos',        tag: 'Turismo' },
  { key: 'fotografia-restaurantes', prompt: 'fotografía para restaurantes y locales gastronómicos',              tag: 'Turismo' },
  { key: 'fotografia-eventos',      prompt: 'cobertura fotográfica de eventos corporativos',                     tag: 'Eventos' },
  { key: 'preparar-la-sesion',      prompt: 'cómo preparar un espacio o negocio antes de la sesión de fotos',    tag: 'Técnica' },

  // ─── Ampliación 2026-09-16 ─────────────────────────────────────────────────
  // Un subject = un post (ver topicBase). Con 10 subjects y 7 ya cubiertos, el
  // generador tenía 3 posts de recorrido: financiar la API no habría llenado la
  // cola, sólo habría comprado tres artículos. Esto es lo que faltaba de verdad.
  //
  // Verificado contra los 39 posts publicados: ninguno de estos temas tiene
  // cobertura. Los 29 escritos a mano ya cubren luz, permisos de drone, staging,
  // edición, resolución y recortes, así que nada de eso se repite acá.

  // Inmobiliaria — el recorrido y el video, que el corpus no toca
  { key: 'tour-virtual-360',        prompt: 'tours virtuales 360° para mostrar una propiedad sin visita presencial', tag: 'Inmobiliaria' },
  { key: 'video-recorrido',         prompt: 'el video recorrido de una propiedad para portales y redes',           tag: 'Inmobiliaria' },
  { key: 'antes-despues-remodelacion', prompt: 'fotografiar una remodelación antes y después',                     tag: 'Inmobiliaria' },
  { key: 'marca-personal-corredor', prompt: 'fotos de marca personal para un corredor de propiedades',             tag: 'Inmobiliaria' },

  // Drone — usos que no son la propiedad urbana ya cubierta
  { key: 'drone-avance-obra',       prompt: 'registro aéreo del avance de una obra mes a mes',                     tag: 'Drone' },
  { key: 'drone-agricola',          prompt: 'fotografía aérea para agricultura, parronales y packing del valle',   tag: 'Drone' },

  // Empresas — rubros de la región sin cobertura
  { key: 'fotos-google-business',   prompt: 'las fotos del perfil de Google Business de un negocio local',         tag: 'Empresas' },
  { key: 'fotografia-industrial',   prompt: 'fotografía industrial y minera en la región',                         tag: 'Empresas' },
  { key: 'fotografia-salud',        prompt: 'fotografía para clínicas, consultas y centros de salud',              tag: 'Empresas' },
  { key: 'fotografia-gimnasios',    prompt: 'fotografía para gimnasios y centros deportivos',                      tag: 'Empresas' },
  { key: 'fotografia-educacion',    prompt: 'fotografía para colegios y centros educativos',                       tag: 'Empresas' },
  { key: 'fotografia-automotriz',   prompt: 'fotografía para automotoras y venta de vehículos',                    tag: 'Empresas' },
  { key: 'video-corporativo',       prompt: 'el video corporativo corto para redes y sitio web',                   tag: 'Empresas' },
  { key: 'como-cotizar',            prompt: 'cómo cotizar y comparar presupuestos de fotografía profesional',      tag: 'Empresas' },

  // Turismo y comercio local
  { key: 'fotografia-pisqueras',    prompt: 'fotografía para viñas y pisqueras del valle',                         tag: 'Turismo' },
  { key: 'fotografia-retail',       prompt: 'fotografía de tiendas, vitrinas y retail local',                      tag: 'Turismo' },
  { key: 'fotos-menu-delivery',     prompt: 'las fotos de menú para apps de delivery',                             tag: 'Turismo' },

  // Técnica
  { key: 'sesion-con-mal-tiempo',   prompt: 'qué pasa si el día de la sesión está nublado o con lluvia',           tag: 'Técnica' },

  // ─── Ampliación 2026-10-13 ─────────────────────────────────────────────────
  // La cola se había secado (0 pendientes, último post el 07-10) y de los 28 subjects
  // anteriores sólo 10 seguían sin cobertura: el resto ya tiene un post escrito a mano
  // con otro slug (pisqueras, salud, cotización, Google, delivery, industrial, drone
  // agrícola, retail). Un subject = un post, así que éstos son rubros y casos que el
  // corpus de 49 posts no toca, verificados contra los slugs publicados.
  { key: 'casas-de-playa-segunda-vivienda', prompt: 'fotografía de casas de playa y segundas viviendas para vender o arrendar en temporada', tag: 'Inmobiliaria' },
  { key: 'proyecto-inmobiliario-showroom',  prompt: 'fotografía de un proyecto inmobiliario nuevo: showroom, departamento piloto y entorno', tag: 'Inmobiliaria' },
  { key: 'negocio-antes-de-inaugurar',      prompt: 'las fotos que un negocio necesita antes de inaugurar',                tag: 'Empresas' },
  { key: 'fotografia-belleza-spa',          prompt: 'fotografía para peluquerías, centros de estética y spa',              tag: 'Empresas' },
  { key: 'fotografia-arquitectura-interiorismo', prompt: 'fotografía de proyectos para arquitectos y diseñadores de interiores', tag: 'Empresas' },
  { key: 'fotografia-veterinarias',         prompt: 'fotografía para veterinarias y centros de mascotas',                  tag: 'Empresas' },
  { key: 'fotografia-servicios-profesionales', prompt: 'fotografía para estudios jurídicos, contables y de consultoría',   tag: 'Empresas' },
  { key: 'fotografia-eventos-deportivos',   prompt: 'cobertura fotográfica de eventos deportivos y corridas',              tag: 'Eventos' },
  { key: 'fotografia-glamping-ecoturismo',  prompt: 'fotografía para glamping, camping y ecoturismo',                      tag: 'Turismo' },

  // ─── Ampliación 2026-10-29 ─────────────────────────────────────────────────
  // La cola volvió a 0 y quedaban 3 combinaciones. Verificados contra los 92 slugs
  // publicados: ninguno cubre tienda online, contenido mensual, anuncios pagados,
  // la web de una pyme, propiedades de lujo, cervecerías ni fundaciones.
  { key: 'fotos-tienda-online',             prompt: 'fotos de producto para tienda online y Mercado Libre',                tag: 'Empresas' },
  { key: 'contenido-mensual-redes',         prompt: 'una sesión mensual de fotos para tener contenido propio en redes sociales', tag: 'Empresas' },
  { key: 'fotos-para-anuncios',             prompt: 'fotos pensadas para anuncios pagados en Instagram, Facebook y Google', tag: 'Empresas' },
  { key: 'fotos-sitio-web-pyme',            prompt: 'las fotos que necesita el sitio web de una pyme, página por página',  tag: 'Empresas' },
  { key: 'propiedades-de-lujo',             prompt: 'fotografía de propiedades de alto valor y casas de lujo',             tag: 'Inmobiliaria' },
  { key: 'fotografia-cervecerias',          prompt: 'fotografía para cervecerías artesanales y destilerías del valle',     tag: 'Turismo' },
  { key: 'fotografia-fundaciones-ong',      prompt: 'fotografía para fundaciones, ONG y proyectos sociales',               tag: 'Empresas' },
  // ─── Ampliación 2026-11-10 ─────────────────────────────────────────────────
  // La cola llevaba en 0 desde el 11-02 y el generador reportó 0 combinaciones
  // libres. Verificados contra los 110 slugs publicados: ninguno cubre estos
  // rubros ni estos casos.
  { key: 'planos-y-plantas-propiedad',      prompt: 'planos y plantas 2D de una propiedad como complemento de las fotos',  tag: 'Inmobiliaria' },
  { key: 'catalogo-uniforme-corredora',     prompt: 'un estilo fotográfico uniforme para todas las publicaciones de una corredora', tag: 'Inmobiliaria' },
  { key: 'reels-verticales-propiedades',    prompt: 'video vertical corto de una propiedad para Reels y TikTok',           tag: 'Inmobiliaria' },
  { key: 'fotografia-constructoras',        prompt: 'fotografía para constructoras: obras entregadas y portafolio',        tag: 'Empresas' },
  { key: 'fotografia-cafeterias-panaderias', prompt: 'fotografía para cafeterías, panaderías y pastelerías',               tag: 'Turismo' },
  { key: 'fotografia-moda-tiendas-ropa',    prompt: 'fotografía para tiendas de ropa y marcas de moda locales',            tag: 'Empresas' },
  { key: 'fotografia-joyeria-artesania',    prompt: 'fotografía de joyería, artesanía y piezas pequeñas',                  tag: 'Empresas' },
  { key: 'fotografia-talleres-mecanicos',   prompt: 'fotografía para talleres mecánicos y servicios técnicos',             tag: 'Empresas' },
  { key: 'fotografia-coworking',            prompt: 'fotografía para coworks y oficinas compartidas',                      tag: 'Empresas' },
  { key: 'fotografia-transporte-logistica', prompt: 'fotografía para empresas de transporte, flotas y logística',          tag: 'Empresas' },
  { key: 'fotografia-energia-solar',        prompt: 'fotografía para instaladores de paneles solares y proyectos de energía', tag: 'Empresas' },
  { key: 'fotografia-pesca-acuicultura',    prompt: 'fotografía para caletas, pesca y cultivos marinos de la región',      tag: 'Empresas' },
  { key: 'fotos-para-licitaciones',         prompt: 'fotos para licitaciones, propuestas y presentaciones comerciales',    tag: 'Empresas' },
  { key: 'fotos-para-prensa',               prompt: 'fotos para comunicados de prensa y medios locales',                   tag: 'Empresas' },
  { key: 'fotos-marca-empleadora',          prompt: 'fotos para reclutar: mostrar el lugar de trabajo y al equipo',        tag: 'Empresas' },
  { key: 'fotos-para-franquicias',          prompt: 'fotografía coherente para franquicias y negocios con varias sucursales', tag: 'Empresas' },
  { key: 'fotografia-instituciones-publicas', prompt: 'fotografía para municipios e instituciones públicas',               tag: 'Empresas' },
  { key: 'fotografia-artistas-musicos',     prompt: 'fotografía de prensa para músicos, artistas y bandas',                tag: 'Empresas' },
  { key: 'fotografia-conferencistas-autores', prompt: 'retratos para conferencistas, autores y consultores independientes', tag: 'Empresas' },
  { key: 'fotografia-surf-deportes-acuaticos', prompt: 'fotografía para escuelas de surf y deportes acuáticos',            tag: 'Turismo' },
  { key: 'fotografia-campos-de-golf',       prompt: 'fotografía para campos de golf y clubes deportivos',                  tag: 'Turismo' },
  { key: 'fotografia-museos-centros-culturales', prompt: 'fotografía para museos, galerías y centros culturales',          tag: 'Turismo' },
  { key: 'fotografia-mercados-rutas-gastronomicas', prompt: 'fotografía de mercados y rutas gastronómicas locales',        tag: 'Turismo' },
  { key: 'fotografia-graduaciones',         prompt: 'cobertura fotográfica de graduaciones y licenciaturas',               tag: 'Eventos' },
  { key: 'celular-vs-fotografo',            prompt: 'fotos con celular frente a contratar un fotógrafo profesional',       tag: 'Técnica' },
  { key: 'imagenes-ia-vs-fotos-reales',     prompt: 'imágenes generadas con IA frente a fotos reales del negocio',         tag: 'Técnica' },
  { key: 'cada-cuanto-renovar-fotos',       prompt: 'cada cuánto conviene renovar las fotos de un negocio',                tag: 'Técnica' },
  { key: 'guia-de-estilo-fotografico',      prompt: 'una guía de estilo fotográfico para que la marca se vea siempre igual', tag: 'Técnica' },
  { key: 'fondo-blanco-vs-ambientada',      prompt: 'producto en fondo blanco frente a foto ambientada',                   tag: 'Técnica' },

  // ─── Ampliación 2026-12-08 ─────────────────────────────────────────────────
  // El espacio se agotó el 2026-12-08 (0 combinaciones, cola en 0). Rubros de
  // la región que el corpus aún no cubre — un subject = un post.
  { key: 'fotografia-olivares-agroturismo',     prompt: 'fotografía para olivares, almazaras y agroturismo en el Valle del Elqui y Limarí', tag: 'Turismo' },
  { key: 'fotografia-productos-regionales',     prompt: 'fotografía de productos regionales (papaya, dulces, conservas) para vender fuera de la región', tag: 'Empresas' },
  { key: 'fotografia-proveedores-mineros',      prompt: 'fotografía para proveedores de la minería: equipos, faenas y certificaciones', tag: 'Empresas' },
  { key: 'fotografia-casas-patrimoniales',      prompt: 'fotografiar casas patrimoniales del centro histórico de La Serena para venta o arriendo', tag: 'Inmobiliaria' },
  { key: 'fotografia-residencias-adulto-mayor', prompt: 'fotografía para residencias y centros de adulto mayor', tag: 'Empresas' },
  { key: 'fotografia-tiendas-de-mascotas',      prompt: 'fotografía para tiendas de mascotas, peluquerías caninas y guarderías', tag: 'Empresas' },
  { key: 'fotografia-banqueteria-catering',     prompt: 'fotografía para banqueteras y servicios de catering', tag: 'Eventos' },
  { key: 'fotografia-bares-cocteleria',         prompt: 'fotografía para bares y coctelería: tragos, barra y ambiente nocturno', tag: 'Turismo' },
  { key: 'fotografia-maquinaria-arriendo',      prompt: 'fotografía de maquinaria y equipos para arriendo o venta', tag: 'Empresas' },
  { key: 'fotografia-servicios-a-domicilio',    prompt: 'fotografía para empresas de servicios a domicilio (gasfitería, aseo, jardinería)', tag: 'Empresas' },
  { key: 'fotografia-escuelas-de-conduccion',   prompt: 'fotografía para escuelas de conducción y centros de capacitación', tag: 'Empresas' },
  { key: 'fotos-campana-financiamiento-colectivo', prompt: 'fotos para una campaña de financiamiento colectivo o preventa', tag: 'Técnica' },
];

const ANGLES = [
  { key: 'guia',        prompt: 'una guía completa para quien nunca ha contratado este servicio' },
  { key: 'checklist',   prompt: 'un checklist de preparación — qué dejar listo antes de que llegue el fotógrafo' },
  { key: 'errores',     prompt: 'los errores más comunes y cómo evitarlos' },
  { key: 'que-esperar', prompt: 'qué esperar del proceso: cómo se agenda, cuánto dura y qué se entrega' },
  { key: 'vale-la-pena', prompt: 'cuándo vale la pena invertir en fotografía profesional y cuándo no hace falta' },
];

/* Interleaved: each lap covers all 10 subjects, each paired with a different
   angle offset, so consecutive posts never share subject OR angle, and over
   5 laps every (subject, angle) pair appears exactly once. Deterministic,
   therefore auditable. */
function* topicCombinations() {
  for (let lap = 0; lap < ANGLES.length; lap++) {
    for (let s = 0; s < SUBJECTS.length; s++) {
      const subject = SUBJECTS[s];
      const angle = ANGLES[(s + lap) % ANGLES.length];
      yield {
        prompt: `${subject.prompt} — ${angle.prompt}`,
        slug: `${subject.key}-${angle.key}`,
        tag: subject.tag,
      };
    }
  }
}

/* Un SUBJECT recibe UN post, cualquiera sea el ángulo.

   La selección deduplicaba por slug exacto, y el slug es `subject-angle`. Los
   cinco ángulos de un mismo subject son cinco slugs distintos, así que los cinco
   pasaban: cinco artículos sobre el mismo tema, compitiendo entre sí por las
   mismas búsquedas.

   Medido el 2026-09-16, antes de que este generador tuviera crédito para correr:
   7 de los 10 subjects YA tienen un post publicado, y el generador habría
   escrito los otros 4 ángulos de cada uno — 28 gemelos en la primera corrida
   financiada. El corpus está limpio hoy sólo porque el generador nunca pudo
   correr; los 39 posts vivos se escribieron a mano.

   Es el mismo defecto que Marpolis tenía en el monorepo (corregido el
   2026-09-16, #1178): allí la ZONA sí era identidad y sólo colapsaba el ángulo.
   Acá no hay zona — un subject es un subject. Google no elige entre cinco
   páginas casi idénticas: no rankea ninguna. */
const ANGLE_KEYS = ANGLES.map((a) => a.key);

function topicBase(slug) {
  const hit = ANGLE_KEYS.find((k) => String(slug).endsWith(`-${k}`));
  return hit ? String(slug).slice(0, -(hit.length + 1)) : String(slug);
}

// ─── Utilities ───────────────────────────────────────────────────────────────

function existingSlugs() {
  const out = new Set();
  for (const dir of [QUEUE_DIR, PUBLISHED_DIR]) {
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith('.json')) continue;
      try {
        out.add(JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')).slug);
      } catch { /* corrupt file: ignore */ }
    }
  }
  // Never collide with a page that already exists on the site.
  if (fs.existsSync('blog')) {
    for (const f of fs.readdirSync('blog')) {
      if (f.endsWith('.html')) out.add(f.replace(/\.html$/, ''));
    }
  }
  out.add('index');
  return out;
}

// Normalized headline key: the duplicate that matters is the one the reader
// and the search engine see as the same, not the byte-identical one.
function titleKey(s) {
  return String(s == null ? '' : s)
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/^(?:the|a|an) /, '');
}

function existingTitles() {
  const out = new Set();
  for (const dir of [QUEUE_DIR, PUBLISHED_DIR]) {
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith('.json')) continue;
      try {
        const p = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
        if (p.title) out.add(titleKey(p.title));
      } catch { /* corrupt file: ignore */ }
    }
  }
  return out;
}

// ─── Prompt ──────────────────────────────────────────────────────────────────

const SYSTEM_PROMPT = `Escribes para el blog de TapePhoto (tapephoto.com/blog/), el estudio de fotografía
comercial de Carlos Martínez en La Serena y Coquimbo, Chile. TapePhoto vende fotografía
inmobiliaria, corporativa, de hoteles y turismo, y cobertura aérea con drone. El lector
típico es un corredor de propiedades, dueño de un negocio local o administrador de un
hotel o cabaña que está evaluando contratar fotografía profesional.

VOZ
- Español de Chile, claro y directo. Registro profesional pero cercano, sin tecnicismos
  innecesarios. Trata al lector como un adulto que sabe de su negocio pero no de fotografía.
- Frases cortas. Detalle concreto donde exista.
- Nada de "¡Descubre el maravilloso mundo de la fotografía!". Sin entusiasmo de signos
  de exclamación. Sin relleno.

REGLAS EDITORIALES — OBLIGATORIAS, NO NEGOCIABLES
1. NUNCA inventes precios, tarifas ni valores de sesión. TapePhoto cotiza caso a caso.
   Si el tema exige hablar de costo, escribe alrededor de él (qué hace variar el precio:
   metros cuadrados, cantidad de ambientes, si incluye drone) y remite a cotizar.
   Tampoco cifras de ejemplo (ni en pesos, dólares ni UF) ni condiciones de pago
   (anticipos, abonos, pago por adelantado). Para comparar propuestas usa términos
   relativos: la cotización más alta, la más baja.
2. NUNCA inventes estadísticas, estudios, porcentajes ni citas. Si no puedes respaldar un
   número, escribe la idea sin el número o di explícitamente que varía.
3. NUNCA inventes datos del mercado inmobiliario chileno, plazos de venta ni cifras de
   portales. Escribe sobre proceso y criterio, no sobre cifras.
4. Nada de nombres de clientes, marcas ni propiedades específicas. Habla en general.
5. El objetivo es ser útil primero. Un artículo que enseña a preparar bien una propiedad
   vale más que uno que solo vende la sesión.
6. Para hablar de dinero escribe "dinero", nunca "plata" ("gastar dinero", no "gastar plata").
   "Plata" solo vale como metal (joyería, platería).

JSON — the format matters as much as the text
- Devuelve SOLO un objeto JSON válido. Sin texto antes ni después, sin bloques de código.
- Sin comillas tipográficas ni comillas dobles dentro de los valores. Para enfatizar un
  término usa guiones — así. Una comilla sin escapar destruye el artículo completo.
- Sin saltos de línea literales dentro de un string. Un párrafo = un string.

FORMATO — devuelve exactamente esta forma:
{
  "title": "titular claro, máximo 70 caracteres, sin clickbait",
  "tag": "uno de: Inmobiliaria, Drone, Empresas, Turismo, Eventos, Técnica",
  "description": "meta description, 140-160 caracteres, sin comillas",
  "lede": "párrafo de apertura, 2-3 frases, nombra el problema real",
  "readTime": "7 min",
  "faq": [
    { "q": "una pregunta que la gente realmente busca", "a": "respuesta de 2-4 frases" }
  ],
  "sections": [
    { "type": "h2", "text": "subtítulo" },
    { "type": "p",  "text": "párrafo" },
    { "type": "ul", "items": [ "item", "item" ] }
  ]
}

El orden importa: "faq" va ANTES de "sections" porque sections es largo. Escribe primero
las 3 entradas de FAQ y luego desarrolla el cuerpo.

ESTRUCTURA — la extensión es un requisito, no una sugerencia
- 6 a 8 bloques h2, cada uno seguido de 2-3 párrafos completos. Al menos una lista ul.
- MÍNIMO 900 palabras, objetivo 1100. Un artículo de 500 palabras no responde nada en
  profundidad. Desarrolla cada sección.
- Párrafos de 3-5 frases. Explica el porqué, no solo el qué. Anticipa la objeción del
  lector.
- Exactamente 3 entradas de FAQ, redactadas como búsquedas reales.
- Cuando el tema sea inmobiliario, es natural mencionar que las fotos se publican en
  portales; menciona Marpolis (marpolis.com) solo si encaja de forma genuina, nunca forzado.
- El texto debe servir tanto a quien nunca ha contratado fotografía como a un corredor
  que publica propiedades cada semana.`;

// ─── API call ────────────────────────────────────────────────────────────────

async function generateOne(combo, apiKey) {
  const userPrompt = `Escribe un artículo para el blog de TapePhoto sobre: ${combo.prompt}`;

  const data = await callClaude({
    apiKey,
    model: MODEL,
    maxTokens: 12000,
    timeoutMs: REQUEST_TIMEOUT_MS,
    system: withHumanizeRules(SYSTEM_PROMPT, 'es'),
    user: userPrompt,
  });
  return extractPost(data.content[0].text);
}

// The model does not always return bare JSON — it sometimes wraps it in a code
// fence or adds a sentence around it. Cut the first balanced JSON value out
// rather than losing the (already paid-for) article.
function extractPost(raw) {
  const text = String(raw).trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```\s*$/, '');

  const start = text.indexOf('{');
  if (start === -1) throw new Error('response contains no JSON');

  let depth = 0, inStr = false, escaped = false, end = -1;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inStr) {
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) { end = i + 1; break; }
  }
  if (end === -1) throw new Error('incomplete JSON (truncated response?)');

  return JSON.parse(text.slice(start, end));
}

// A malformed block does not justify throwing away the article: drop the block,
// revalidate what remains.
function repair(post) {
  if (!Array.isArray(post.sections)) return;
  post.sections = post.sections.filter((s) => {
    if (!s || !s.type) return false;
    if (s.type === 'ul') {
      if (!Array.isArray(s.items)) return false;
      s.items = s.items.filter((it) => typeof it === 'string' && it.trim());
      return s.items.length > 0;
    }
    return typeof s.text === 'string' && s.text.trim().length > 0;
  });
  if (Array.isArray(post.faq)) {
    post.faq = post.faq.filter((f) => f && f.q && f.a);
  }
}

function validate(post, takenTitles) {
  for (const k of ['title', 'description', 'lede']) {
    if (!post[k] || typeof post[k] !== 'string') return `missing ${k}`;
  }
  if (takenTitles.has(titleKey(post.title))) return `duplicate headline: "${post.title}"`;
  if (!Array.isArray(post.sections) || post.sections.length < 4) return 'too few sections';
  if (!Array.isArray(post.faq) || post.faq.length < 1) return 'empty faq';
  for (const f of post.faq) if (!f.q || !f.a) return 'incomplete faq entry';
  // Length is verified, not trusted to the prompt: a truncated post is useless.
  const words = post.sections.reduce((n, s) => n + (s.type === 'ul'
    ? s.items.reduce((m, it) => m + it.split(/\s+/).length, 0)
    : s.text.split(/\s+/).length), 0);
  if (words < MIN_WORDS) return `only ${words} words (minimum ${MIN_WORDS})`;
  // No prices to prospects (Carlos's rule): rule 1 alone let sample CLP figures through.
  const price = JSON.stringify(post).match(PRICE_RE);
  if (price) return `mentions a price or payment term: "${price[0]}"`;
  return null;
}

// ─── Main ────────────────────────────────────────────────────────────────────

async function main() {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!claudeConfigured()) {
    console.error('Error: Neither CLAUDE_CODE_OAUTH_TOKEN nor ANTHROPIC_API_KEY is set');
    process.exit(1);
  }

  fs.mkdirSync(QUEUE_DIR, { recursive: true });
  fs.mkdirSync(PUBLISHED_DIR, { recursive: true });

  const taken = existingSlugs();
  const takenTitles = existingTitles();

  // Descarta también cualquier subject que ya tenga cobertura en OTRO ángulo,
  // que es lo que produce gemelos. Ver topicBase().
  const takenBases = new Set([...taken].map(topicBase));
  const chosen = [];
  for (const combo of topicCombinations()) {
    if (chosen.length >= COUNT) break;
    if (taken.has(combo.slug)) continue;
    const base = topicBase(combo.slug);
    if (takenBases.has(base)) continue;
    takenBases.add(base);
    chosen.push(combo);
  }
  if (chosen.length < COUNT) {
    console.log(`::warning::Topic space nearly exhausted — only ${chosen.length} unused combination(s) left. Extend SUBJECTS/ANGLES in _deploy/blog-queue.js.`);
  }

  console.log(`Generating ${chosen.length} post(s)…`);
  let written = 0, abandoned = 0;

  topics:
  for (const combo of chosen) {
    console.log(`  topic: ${combo.prompt}`);
    let accepted = null, lastWhy = null;

    for (let attempt = 1; attempt <= MAX_ATTEMPTS && !accepted; attempt++) {
      let post;
      try {
        post = await generateOne(combo, apiKey);
      } catch (e) {
        if (e.isBlock) {
          console.error(`::error::${e.message} — aborting the run; ${written} post(s) already written will still be committed.`);
          break topics;
        }
        lastWhy = e.message;
        console.error(`  · attempt ${attempt}/${MAX_ATTEMPTS}: ${e.message}`);
        if (attempt < MAX_ATTEMPTS) await new Promise((r) => setTimeout(r, attempt * 3000));
        continue;
      }

      repair(post);
      const why = validate(post, takenTitles);
      if (why) {
        lastWhy = why;
        console.error(`  · attempt ${attempt}/${MAX_ATTEMPTS}: ${why}`);
        if (attempt < MAX_ATTEMPTS) await new Promise((r) => setTimeout(r, attempt * 3000));
      } else {
        accepted = post;
      }
    }

    if (!accepted) {
      console.error(`  ✗ abandoned after ${MAX_ATTEMPTS} attempts (${lastWhy})`);
      abandoned++;
      continue;
    }

    accepted.slug = combo.slug;
    accepted.tag = accepted.tag || combo.tag;
    accepted.topic = combo.prompt;
    accepted.created = new Date().toISOString().slice(0, 10);
    if (!accepted.readTime) accepted.readTime = '7 min';

    taken.add(accepted.slug);
    takenTitles.add(titleKey(accepted.title));

    const file = path.join(QUEUE_DIR, `${accepted.created}-${accepted.slug}.json`);
    fs.writeFileSync(file, JSON.stringify(accepted, null, 2) + '\n', 'utf8');
    console.log(`  ✓ ${accepted.slug}`);
    written++;
  }

  const pending = fs.readdirSync(QUEUE_DIR).filter((f) => f.endsWith('.json')).length;
  console.log(`\nDone: ${written} queued, ${abandoned} abandoned. Pending now: ${pending}`);
  if (written === 0 && chosen.length > 0) process.exitCode = 1;
}

main().catch((e) => { console.error(e); process.exit(1); });
