import { supabase } from './supabase'
import { traerTodo } from './paginado'
import type { ReglaDelCobro } from './precios'
import type {
  Teacher,
  Plan,
  Student,
  Membership,
  ClassSession,
  Reservation,
  Payment,
  Alert,
  AppNotification,
  MonthlyRevenue,
  Discipline,
  ClassKind,
  Profile,
  Role,
  Room,
  ClassOccurrence,
  Feriado,
  DisciplineItem,
  PaymentMethod,
  StudioSetting,
  PermissionKey,
  PermissionMatrix,
  UserPermission,
  FixedSlot,
  StudentNote,
  Promocion,
} from './types'

// ---------------------------------------------------------------
// Helpers de fechas
//
// Hay dos cosas distintas y conviene no mezclarlas: FORMATEAR una fecha
// que ya se tiene, y averiguar QUÉ DÍA ES HOY. La primera no depende del
// huso; la segunda sí, y es la del estudio.
// ---------------------------------------------------------------

const HUSO_DEL_ESTUDIO = 'America/Argentina/Buenos_Aires'

/**
 * Formatea una fecha con sus componentes locales. Es un formateador PURO
 * y no convierte de huso, a propósito: `addDays` arma un Date con
 * componentes locales y se lo pasa a esta función, así que si acá adentro
 * se convirtiera a la hora del estudio, sumar un día correría la fecha
 * para siempre en todo navegador al este de Buenos Aires.
 */
export function localISO(d: Date = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/**
 * Qué día es hoy para el estudio, no para quien mira la pantalla. La
 * migración 0016 ya fijó este criterio para la plata —el día se deriva del
 * huso del estudio y no de quién escribe— y vale igual acá: una alumna
 * mirando el portal desde España a las dos de la mañana tiene que ver el
 * mismo "hoy" que recepción, o le aparecen las clases del día siguiente.
 */
export function hoyISO(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: HUSO_DEL_ESTUDIO })
}

/**
 * El ahora del estudio: qué día es y qué hora es, en el mismo huso.
 *
 * Las dos cosas juntas y de una sola lectura del reloj, a propósito.
 * Pedirlas por separado —hoyISO() y después la hora— abre una ventana de
 * un instante en la que las dos llamadas caen a los dos lados de la
 * medianoche, y ahí la fecha dice hoy y la hora dice 00:00 de mañana.
 * Pasa una vez cada nunca y sería imposible de reproducir.
 */
export function ahoraDelEstudio(): { fecha: string; hora: string } {
  const partes = new Intl.DateTimeFormat('en-CA', {
    timeZone: HUSO_DEL_ESTUDIO,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    // h23 y no hour12: false: con hour12 en false, algunos motores
    // devuelven "24:00" a la medianoche en vez de "00:00", y "24:00"
    // compara mal contra cualquier horario de clase.
    hourCycle: 'h23',
  }).formatToParts(new Date())
  const p = (tipo: string) => partes.find((x) => x.type === tipo)?.value ?? '00'
  return {
    fecha: `${p('year')}-${p('month')}-${p('day')}`,
    hora: `${p('hour')}:${p('minute')}`,
  }
}

const enMinutos = (hhmm: string): number => {
  const [h, m] = hhmm.split(':').map(Number)
  return (h || 0) * 60 + (m || 0)
}

/**
 * ¿Ya cerró la reserva de esta clase?
 *
 * El bug que esto arregla: hasta acá la comparación era solo por fecha, y
 * entonces a las 20:00 el portal seguía ofreciendo "Reservar" en la clase
 * de las 8:00 de esa misma mañana. Desde que el motor de la 0029 está
 * encendido eso no es un botón inútil: la base acepta la reserva y le
 * descuenta la clase.
 *
 * `minutosDeCorte` es booking_cutoff_minutes (migración 0038): cuánto
 * antes del inicio se cierra. En cero cierra al empezar, que es el
 * default y lo que arregla el síntoma.
 *
 * Esto es lo que la pantalla muestra, no lo que decide: el reloj del
 * navegador lo maneja quien mira. El freno de verdad es el trigger
 * `reservations_agenda` de la 0038.
 */
export function reservaCerrada(
  fecha: string,
  hora: string,
  ahora: { fecha: string; hora: string } = ahoraDelEstudio(),
  minutosDeCorte = 0
): boolean {
  if (fecha !== ahora.fecha) return fecha < ahora.fecha
  return enMinutos(hora) - minutosDeCorte <= enMinutos(ahora.hora)
}

/**
 * Cuántos minutos antes del inicio se abre la lista de asistencia
 * (`attendance_open_minutes`, 0085).
 *
 * Con `settingNum` y el mismo 30 por defecto que la base, a propósito: la
 * función `asistencia_abre_minutos` de la 0085 copia lo que hace
 * `Number()` acá —vacío es 0, lo que no es número es 30, negativo es 0—
 * para que las dos mitades de la regla lean el mismo número. Sin la
 * migración corrida la fila no viene y esto da 30: la pantalla ya espera
 * la ventana aunque la base todavía acepte marcar a cualquier hora.
 */
export function minutosDeAsistencia(settings: Settings): number {
  return Math.max(0, settingNum(settings, 'attendance_open_minutes', 30))
}

/**
 * ¿Ya se puede marcar presente o ausente en esa clase?
 *
 * El 27/09 una profesora marcó ausente una reserva de 25 días adelante y
 * la base lo aceptó: la persona perdía la clase por algo que no pasó, y
 * la profesora no lo podía deshacer. Desde la 0085 la base lo rechaza
 * para todos los roles; esto es para no ofrecer el botón que va a fallar.
 *
 * `hora` tiene que ser la de ESE día (la de la instancia si el estudio la
 * corrió), porque la base compara contra `inicio_de_clase`.
 *
 * Por el reloj del navegador, truncado al minuto: puede abrir hasta un
 * minuto DESPUÉS que la base, nunca antes, que es el lado seguro.
 */
export function asistenciaAbierta(
  fecha: string,
  hora: string,
  minutosAntes: number,
  ahora: { fecha: string; hora: string } = ahoraDelEstudio()
): boolean {
  return minutosHasta(fecha, hora || '00:00', ahora) <= Math.max(0, minutosAntes)
}

/**
 * Desde cuándo se puede marcar esa clase, para decírselo a quien mira.
 * Día y hora, porque con una ventana grande —o una clase temprano— la
 * apertura cae el día anterior.
 */
export function aperturaDeAsistencia(
  fecha: string,
  hora: string,
  minutosAntes: number
): { fecha: string; hora: string } {
  const [y, m, d] = fecha.split('-').map(Number)
  // Date.UTC como calendario neutro, igual que `minutosHasta`: acá sólo
  // se resta una distancia, y en UTC un día son 1440 minutos siempre.
  const t = new Date(
    Date.UTC(y, m - 1, d) + (enMinutos(hora || '00:00') - Math.max(0, minutosAntes)) * 60000
  ).toISOString()
  return { fecha: t.slice(0, 10), hora: t.slice(11, 16) }
}

/**
 * Cuántos minutos faltan para que empiece esa clase, según el reloj del
 * estudio. Negativo si ya empezó.
 *
 * El día se pasa a minutos absolutos con `Date.UTC` —no con la fecha
 * local— porque lo único que hace falta es la distancia entre dos días, y
 * en UTC un día son 1440 minutos siempre. La hora del día ya viene del
 * huso del estudio (`ahoraDelEstudio`).
 */
function minutosHasta(
  fecha: string,
  hora: string,
  ahora: { fecha: string; hora: string } = ahoraDelEstudio()
): number {
  const dia = (iso: string) => {
    const [y, m, d] = iso.split('-').map(Number)
    return Date.UTC(y, m - 1, d) / 60000
  }
  return dia(fecha) + enMinutos(hora) - (dia(ahora.fecha) + enMinutos(ahora.hora))
}

/**
 * Si cancelar esa clase AHORA devuelve la clase al plan, o si se pierde.
 *
 * Es la misma cuenta que hace la base al sellar `cancel_kind` (0029): en
 * plazo es `now() <= inicio - cancel_hours`. Acá está repetida porque el
 * cliente tiene que enterarse ANTES de apretar, no después: la base lo
 * clasifica bien y no devuelve la clase, y hasta el 16/09 el portal no
 * decía una palabra al respecto.
 *
 * Que sean dos cuentas separadas es una deuda conocida, y por eso esta
 * versión no puede ser más permisiva que la de la base: si alguna vez se
 * corren un minuto, tiene que avisar de más y no de menos.
 *
 * NO sirve `reservaCerrada` para esto: cruza el día devolviendo
 * `fecha < ahora.fecha` sin mirar el corte, así que con un plazo de más
 * de ocho horas —configurable— mentiría en las clases de la mañana
 * siguiente.
 */
export function cancelacionEnPlazo(
  fecha: string,
  hora: string,
  horasDePlazo: number,
  ahora: { fecha: string; hora: string } = ahoraDelEstudio()
): boolean {
  return minutosHasta(fecha, hora, ahora) >= horasDePlazo * 60
}

/**
 * El tope de devoluciones por período (0076), o null si el estudio no lo
 * encendió.
 *
 * `null` y no un número por defecto, a propósito: con un 2 escrito acá,
 * la pantalla empezaría a decir "le quedan 0 devoluciones" antes de que
 * la migración corra o antes de que el estudio active la regla. El
 * default vive en la base (`devoluciones_tope`), no en el navegador.
 */
export function topeDeDevoluciones(settings: Settings, meta: StudioSetting[]): number | null {
  return settingRige(meta, 'cancel_free_max') ? settingNum(settings, 'cancel_free_max', 0) : null
}

/**
 * Qué le pasa a la clase si esa reserva se cancela AHORA, para poder
 * decirlo antes de apretar y no enterarse después.
 *
 *   'vuelve'      → en plazo y con devoluciones: la clase vuelve al plan.
 *   'sin-cupo'    → en plazo, pero ya gastó las devoluciones del período
 *                   (0076). Avisó bien y aun así la pierde: no es lo mismo
 *                   que llegar tarde, y si reclama la respuesta es otra.
 *   'se-pierde'   → fuera de plazo.
 *   'no-consume'  → la reserva no sale de ningún plan (entró por una
 *                   excepción, `membershipId` en nulo), así que no hay
 *                   nada que perder. Sin esta rama el cartel diría que
 *                   pierde una clase que nunca se le descontó.
 *   'espera'      → está en lista de espera: nunca tomó lugar ni se le
 *                   selló un período, así que cancelar no le cuesta nada.
 *   'suspendida'  → el estudio suspendió esa fecha. La base no sella
 *                   plazo (`cancel_kind` en nulo): no se cuenta ni gasta
 *                   una devolución, a la hora que sea.
 *
 * ESPEJA la clasificación de `consumir_clase` (0076), que es la que
 * decide de verdad y sella el resultado en la fila. Está repetida por el
 * mismo motivo que `cancelacionEnPlazo`: quien cancela tiene que saberlo
 * ANTES. Y como aquella, si alguna vez se corren, tiene que avisar de más
 * y no de menos.
 *
 * Las devoluciones se cuentan como las cuenta la base: canceladas de ESE
 * período selladas 'en plazo'. Las ya selladas, no las que "parecen" en
 * plazo — el sello es el que decide. `restantes` es cuántas le quedan
 * ANTES de esta cancelación; null cuando no hay tope que contar.
 *
 * `reservas` tiene que traer las de esa persona en ese período. Se filtra
 * por `membershipId`, así que pasarle las del estudio entero da lo mismo
 * — pero con las de una profesora, que ve sólo las de sus clases (0058),
 * contaría de menos.
 */
export interface ConsecuenciaDeCancelar {
  caso: 'vuelve' | 'sin-cupo' | 'se-pierde' | 'no-consume' | 'espera' | 'suspendida'
  restantes: number | null
}

export function consecuenciaDeCancelar(
  reserva: Reservation,
  reservas: Reservation[],
  horasDePlazo: number,
  /** El de `topeDeDevoluciones`: null si el tope no rige. */
  tope: number | null,
  opts: { suspendida?: boolean } = {}
): ConsecuenciaDeCancelar {
  // Mismo orden que el trigger: la suspensión manda sobre el reloj.
  if (opts.suspendida) return { caso: 'suspendida', restantes: null }
  if (!reserva.membershipId) {
    return { caso: reserva.status === 'lista de espera' ? 'espera' : 'no-consume', restantes: null }
  }
  if (!cancelacionEnPlazo(reserva.date, reserva.time, horasDePlazo)) {
    return { caso: 'se-pierde', restantes: null }
  }
  // Sin tope, cancelar a tiempo siempre devuelve: es como se comportó el
  // sistema hasta la 0076 y como sigue mientras el estudio no lo encienda.
  if (tope === null) return { caso: 'vuelve', restantes: null }

  const devueltas = reservas.filter(
    (r) =>
      r.membershipId === reserva.membershipId &&
      r.id !== reserva.id &&
      r.status === 'cancelada' &&
      r.cancelKind === 'en plazo'
  ).length
  const restantes = Math.max(0, tope - devueltas)
  return { caso: restantes > 0 ? 'vuelve' : 'sin-cupo', restantes }
}

/**
 * Cuántos días faltan para una fecha, desde el hoy del estudio.
 *
 * Se arma con las partes del ISO y no con `new Date(iso)`, por lo mismo
 * que `addDays`: un ISO suelto se lee como UTC y en este huso eso corre la
 * fecha un día. El `round` cubre el cambio de hora: dos medianoches
 * locales pueden estar a 23 o 25 horas de distancia.
 */
export function diasHasta(hasta: string, desde: string = hoyISO()): number {
  const [ay, am, ad] = desde.split('-').map(Number)
  const [by, bm, bd] = hasta.split('-').map(Number)
  const ms = new Date(by, bm - 1, bd).getTime() - new Date(ay, am - 1, ad).getTime()
  return Math.round(ms / 86_400_000)
}

/** "hoy", "mañana", "en 27 días", "hace 3 días". Sin verbo, para que sirva
 *  tanto para lo que vence como para lo que arranca. */
export function enDias(hasta: string, desde: string = hoyISO()): string {
  const d = diasHasta(hasta, desde)
  if (d < 0) return `hace ${-d === 1 ? 'un día' : `${-d} días`}`
  if (d === 0) return 'hoy'
  if (d === 1) return 'mañana'
  return `en ${d} días`
}

/**
 * La cuenta de días del vencimiento, en palabras.
 *
 * Dice "vence en N días" y no "te quedan N días" a propósito: el último
 * día de la membresía es inclusive —se puede usar—, así que "te quedan"
 * obligaría a decidir si hoy cuenta, y cualquiera de las dos respuestas
 * se lee como un error de uno. "Vence en N días" mide la distancia hasta
 * una fecha, que es lo que no admite discusión. Y la fecha queda al lado,
 * para quien quiera el dato exacto.
 */
export function cuentaDeDias(hasta: string, desde: string = hoyISO()): string {
  return `${diasHasta(hasta, desde) < 0 ? 'venció' : 'vence'} ${enDias(hasta, desde)}`
}

export function addDays(iso: string, days: number): string {
  const [y, m, d] = iso.split('-').map(Number)
  const date = new Date(y, m - 1, d + days)
  return localISO(date)
}

/**
 * Qué día de la semana es esa fecha, con la convención de la grilla:
 * 0 = lunes .. 5 = sábado, y 6 = domingo, que el estudio no abre. No es
 * el `getDay()` de JavaScript, que arranca en domingo: mezclarlas corre
 * la grilla un día entero.
 */
export function diaDeLaFecha(iso: string): number {
  const [y, m, d] = iso.split('-').map(Number)
  return (new Date(y, m - 1, d).getDay() + 6) % 7
}

/** Lunes de la semana que contiene esa fecha (dayOfWeek 0 = lunes). */
export function mondayOf(iso: string = hoyISO()): string {
  return addDays(iso, -diaDeLaFecha(iso))
}

/**
 * La semana de trabajo que le toca a esa fecha, y qué día es dentro de
 * ella: el lunes y el índice 0..5.
 *
 * El domingo no pertenece a ninguna: el estudio no abre, así que se lo
 * trata como la víspera de la semana que viene, con el lunes elegido.
 * Contarlo en la semana que termina —lo que hace `mondayOf`— abre una
 * grilla de lunes a sábado que ya pasó entera, justo el día en que se
 * mira lo que viene.
 */
export function semanaDeTrabajo(iso: string = hoyISO()): { lunes: string; dia: number } {
  const lunes = mondayOf(iso)
  const dia = diaDeLaFecha(iso)
  return dia === 6 ? { lunes: addDays(lunes, 7), dia: 0 } : { lunes, dia }
}

/** Índice de día 0=lunes .. 6=domingo para hoy en el estudio. */
export function todayDayIndex(): number {
  return diaDeLaFecha(hoyISO())
}

const MONTH_LABELS = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic']

export function initials(name: string): string {
  return (
    name
      .split(' ')
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0].toUpperCase())
      .join('') || '?'
  )
}

// ---------------------------------------------------------------
// Estados derivados
// ---------------------------------------------------------------
/** Valor por defecto si la migración 0011 todavía no corrió. */
const EXPIRY_WARNING_DAYS = 5

// ---------------------------------------------------------------
// Parámetros configurables (studio_settings, migración 0011)
// ---------------------------------------------------------------
export type Settings = Record<string, string>

// La cuenta del cobro —el ajuste del medio, la promo, el redondeo— vive
// en `lib/precios.ts`, sin dependencias, para poder probarla contra la
// base sin levantar la app. Se reexporta acá porque es de donde la
// importan las pantallas.
export { precioConAjuste, precioConPromo, precioDeCobro, cobroDeLaBase } from './precios'
export type { PrecioDeCobro, PromoDelCobro, ReglaDelCobro } from './precios'

export function settingNum(settings: Settings, key: string, fallback: number): number {
  const n = Number(settings[key])
  return Number.isFinite(n) ? n : fallback
}

export function settingBool(settings: Settings, key: string, fallback = false): boolean {
  const v = settings[key]
  return v === undefined || v === '' ? fallback : v === 'true'
}

/**
 * ¿Ese parámetro ya rige?
 *
 * Un número puede estar cargado y todavía no aplicarse: es el patrón que
 * estrenó `recovery_max` en la 0046 y que usa `cancel_free_max` (0076).
 * La pantalla tiene que preguntarlo antes de contarle la regla a nadie,
 * porque el valor existe desde que la migración corre y la regla recién
 * desde que el estudio la enciende.
 *
 * Falso cuando la clave no está: si la migración no corrió, la regla no
 * rige. Es el default seguro — deja el comportamiento anterior intacto.
 */
export function settingRige(meta: StudioSetting[], key: string): boolean {
  return meta.find((s) => s.key === key)?.rige === true
}

/**
 * El número de credencial, como se muestra (0067).
 *
 * En la base es un entero; el prefijo y el relleno los pone el estudio
 * desde Configuración, porque son un texto y los textos no se escriben en
 * el código. Se deriva en cada lugar donde se muestra en vez de guardarse
 * armado: si mañana cambian el prefijo, cambian los de todas, incluidas
 * las clientas que ya estaban.
 *
 * Los dígitos se acotan a 8 — alguien que escriba 500 en Configuración no
 * puede llenar la pantalla de ceros.
 */
export function credencial(
  memberNo: number | null | undefined,
  settings: Settings
): string {
  if (!memberNo) return ''
  const digitos = Math.max(0, Math.min(8, Math.trunc(settingNum(settings, 'credencial_digitos', 4))))
  return `${settingText(settings, 'credencial_prefijo', 'CF-')}${String(memberNo).padStart(digitos, '0')}`
}

export function settingText(settings: Settings, key: string, fallback = ''): string {
  return settings[key]?.trim() || fallback
}

/**
 * El desempate entre dos períodos que cubren la misma fecha: cuál le paga
 * la clase.
 *
 * Es el `order by (m.classes_used >= m.classes_total), m.end_date` de
 * `membresia_para` (0037), y está acá una sola vez porque hasta hoy cada
 * pantalla tenía el suyo: la ficha ordenaba por `end_date`, el portal
 * hacía un `.find()` sobre una lista ordenada al revés, y la base miraba
 * el saldo primero. Tres respuestas para una pregunta que tiene una.
 *
 * El síntoma era concreto y del uso real, no hipotético: la clienta toma
 * su clase de prueba el martes, le gusta, paga ese día y se le asigna el
 * plan. El pase queda agotado pero VIVO —muere por fecha, no por uso—,
 * así que los dos períodos cubren los días siguientes. Como el pase vence
 * antes, la ficha mostraba el pase y decía "0 clases restantes" el mismo
 * día que el mostrador le cobró el plan, mientras la base ya estaba
 * descontando del plan nuevo. El número que se veía era el único que
 * mentía.
 *
 * Agotada va última: en Postgres `false` ordena antes que `true`, y acá
 * 0 antes que 1. Entre dos con saldo, la que primero se pierde — que es
 * lo que la 0029 quería, no desperdiciar la que vence antes.
 */
/**
 * ¿Ese período cubre esa fecha? El mismo filtro que `membresia_para`.
 *
 * Ojo con el estado, que es donde esto se venía escribiendo mal: en la
 * base `memberships.status` es una columna GUARDADA y sólo puede ser
 * 'activa', 'suspendida' o 'cancelada'. En el navegador, en cambio,
 * `status` es DERIVADO y además puede ser 'por vencer', 'vencida' o
 * 'futura'. Pedirle `status === 'activa'` a un objeto de acá no es la
 * traducción del `status = 'activa'` de allá: deja afuera a una
 * membresía al día que entró en sus últimos días.
 *
 * Por eso se pregunta por lo que NO es. Y las fechas no hacen falta
 * chequearlas contra 'vencida' ni 'futura': si la fecha cae adentro del
 * rango, esos dos estados no pueden darse para esa fecha.
 */
export function cubreLaFecha(m: Membership, fecha: string): boolean {
  return (
    m.status !== 'suspendida' &&
    m.status !== 'cancelada' &&
    m.startDate <= fecha &&
    m.endDate >= fecha
  )
}

export function ordenDeCobro(a: Membership, b: Membership): number {
  const agotada = (m: Membership) => (m.classesUsed >= m.classesTotal ? 1 : 0)
  return agotada(a) - agotada(b) || a.endDate.localeCompare(b.endDate)
}

function deriveMembershipStatus(
  status: string,
  endDate: string,
  warningDays: number = EXPIRY_WARNING_DAYS,
  startDate?: string,
  esPrueba = false
): Membership['status'] {
  if (status === 'suspendida') return 'suspendida'
  // Antes que cualquier cosa derivada de las fechas: una cancelada (0069)
  // puede tener fechas futuras, y sin esta rama diría 'futura' y seguiría
  // apareciendo como el próximo período — que es exactamente lo que se
  // canceló.
  if (status === 'cancelada') return 'cancelada'
  const today = hoyISO()
  if (endDate < today) return 'vencida'
  // Con el encolado de la 0036 el pago anticipado ya no se solapa: crea una
  // membresía que arranca cuando muere la actual. Sin esta rama diría
  // "activa" un mes antes de empezar, y el portal le ofrecería reservar una
  // clase que la base va a rechazar: el motor de la 0029 descuenta de la
  // membresía que cubre la fecha de la clase, y esta todavía no cubre nada.
  if (startDate && startDate > today) return 'futura'
  // Un pase de prueba nunca está "por vencer", y no es una excepción
  // cosmética: "por vencer" quiere decir "esto se termina y hay que
  // renovarlo", y un pase regalado no se renueva — se termina porque para
  // eso se dio. El discriminador es `is_trial` y no la duración, igual que
  // en la 0037: lo que define a un pase no es que dure poco, es que sea un
  // pase.
  //
  // Sin esto, un pase de 3 días nace amarillo: la ventana de aviso son 5
  // días por defecto, o sea más larga que el pase entero, así que el
  // estado se enciende el día que se asigna y no se apaga nunca. Treinta
  // pases de la apertura son treinta alertas de vencimiento que no
  // significan nada, en el tablero, en la ficha, en el listado y en el
  // portal de cada clienta.
  //
  // Pasa a 'activa', que es un estado que ya aceptan todos los lugares que
  // aceptaban 'por vencer' (el `canBook` del portal, el `correHoy` de la
  // ficha, la cuenta de activas del tablero): por eso el cambio no le saca
  // nada a nadie.
  if (!esPrueba && endDate <= addDays(today, warningDays)) return 'por vencer'
  return 'activa'
}

/**
 * ¿Es una oferta de renovación sin tomar?
 *
 * La cuota de renovación (0041) se emite ANTES de que venza la membresía, y
 * la membresía nueva la crea el pago. Mientras no se paga, entonces, cobra
 * un período que todavía no existe: es lo que el estudio le OFRECIÓ, no lo
 * que la clienta debe. Por eso no suma a la deuda, no genera alerta de
 * cobranza y no entra en el reporte de deudas.
 *
 * Ya cobrada es un cobro como cualquier otro y se cuenta igual que siempre:
 * de ahí que el estado entre en la pregunta y no alcance la columna sola.
 *
 * Se pregunta por lo que NO es —cobrada ni anulada— en vez de comparar
 * contra 'pendiente': así cualquier estado futuro sin cobrar entra solo, en
 * lugar de contarse como deuda hasta que alguien se acuerde de sumarlo acá.
 *
 * Mientras la 0041 no haya corrido la columna no existe, así que esto
 * devuelve false siempre y todo se cuenta como se contaba hasta hoy.
 */
export function esOferta(pago: Pick<Payment, 'status' | 'renuevaMembresiaId'>): boolean {
  if (!pago.renuevaMembresiaId) return false
  return pago.status !== 'pagado' && pago.status !== 'anulado'
}

/**
 * ¿La renovación de esta oferta ya se resolvió por otro camino?
 *
 * Pasa cuando el mostrador le asigna el período a mano ("Renovar") antes
 * de que la clienta pague la oferta: el período nuevo nace con su propia
 * cuota, y la oferta sigue viva hasta que el proceso diario la anula a la
 * mañana siguiente. Cobrarla en esa ventana NO crea nada —`renovar_por_pago`
 * (0041) corta con este mismo predicado y sólo le deja una nota al pago—,
 * así que el mes se cobra dos veces.
 *
 * El predicado es el de la base a propósito, sin mirar estados: si la
 * pantalla dijera otra cosa, ofrecería cobrar algo que la base trata
 * distinto. La ficha y el portal tienen su copia local de lo mismo.
 */
export function ofertaYaResuelta(
  pago: Pick<Payment, 'renuevaMembresiaId'>,
  memberships: Pick<Membership, 'id' | 'studentId' | 'startDate' | 'endDate'>[]
): boolean {
  if (!pago.renuevaMembresiaId) return false
  const vieja = memberships.find((m) => m.id === pago.renuevaMembresiaId)
  return (
    !!vieja &&
    memberships.some((m) => m.studentId === vieja.studentId && m.startDate > vieja.endDate)
  )
}

function derivePaymentStatus(
  status: string,
  dueDate: string,
  renuevaMembresiaId: string | null = null
): Payment['status'] {
  // 'anulado' es un estado propio: no es deuda, pero tampoco es plata
  // cobrada. Mostrarlo como pagado lo sumaba al total cobrado, que es
  // justo el número que la caja tiene que hacer coincidir con lo contado.
  if (status === 'anulado') return 'anulado'
  if (status === 'pagado') return 'pagado'
  // Una oferta de renovación no vence: pasada su fecha sigue siendo una
  // oferta que nadie tomó, por un período que el sistema ya decidió que no
  // existió. Derivarla a 'vencido' la pintaba de rojo en toda pantalla que
  // lee el estado derivado y le armaba la alerta de cobranza del tablero
  // (el `p.status === 'vencido'` de buildAlerts, en este mismo archivo).
  //
  // Y solo eso: acá no se arregla ninguna otra de las tres cuentas que la
  // oferta ensuciaba. Los totales de Pagos y del portal no dependen de esta
  // línea —la contaban igual, derivara 'pendiente' o 'vencido'— y los deja
  // afuera `esOferta()`. El mail "Tenés un pago pendiente" tampoco
  // pasa por acá: el proceso diario consulta la base por su cuenta
  // (status 'pendiente' con due_date pasado) y ahí la oferta se saltea
  // mirando la columna en la fila.
  //
  // Queda 'pendiente' hasta que renovacion_caducar() (0041) la anule, que
  // es lo que el proceso diario tiene que llamar todos los días: sin esa
  // llamada la oferta no se cierra nunca.
  if (renuevaMembresiaId) return 'pendiente'
  if (dueDate < hoyISO()) return 'vencido'
  return 'pendiente'
}

// ---------------------------------------------------------------
// Carga del paquete completo de datos del estudio
// ---------------------------------------------------------------
export interface StudioData {
  teachers: Teacher[]
  plans: Plan[]
  students: Student[]
  memberships: Membership[]
  classes: ClassSession[]
  reservations: Reservation[]
  payments: Payment[]
  monthlyRevenue: MonthlyRevenue[]
  alerts: Alert[]
  rooms: Room[]
  /** Excepciones por fecha: suspensiones y reemplazos (migración 0018) */
  occurrences: ClassOccurrence[]
  /** Catálogo editable desde Configuración (migración 0011) */
  disciplines: DisciplineItem[]
  paymentMethods: PaymentMethod[]
  /**
   * Claves de permiso del usuario logueado (migración 0012). Las resuelve
   * la base con mis_permisos(): rol → matriz → excepción por persona.
   * Vacío mientras la migración no corrió.
   */
  permisos: string[]
  /**
   * Colecciones que este rol NO puede ver. Las políticas de la base
   * devuelven cero filas cuando no hay permiso —no un error—, así que sin
   * esto "no tenés acceso" y "todavía no hay nada" se ven igual: un $0 que
   * miente. Las pantallas lo usan para decir cuál de las dos es.
   */
  denied: string[]
  /** Parámetros del negocio, listos para leer con settingNum/settingBool */
  settings: Settings
  /** Los mismos parámetros con su etiqueta y ayuda, para armar la pantalla */
  settingsMeta: StudioSetting[]
  /** true si el estudio ya cargó credenciales de Mercado Pago */
  mpConfigured: boolean
  /**
   * Los turnos fijos vivos (0048). Vacío mientras la migración no corrió,
   * y también para el rol que no tiene `turnos.ver` — ahí la política
   * devuelve cero filas, como todas.
   */
  turnosFijos: FixedSlot[]
  /**
   * Desde qué fecha están las reservas, mientras falte traer las de antes
   * (ver `fetchReservasAnteriores`). Nulo cuando ya están todas. Las
   * pantallas que cuentan historia lo muestran: un total corto que no se
   * anuncia es el error del 28/12 otra vez.
   */
  reservasDesde: string | null
}

/**
 * Cuántos días para atrás viajan con la carga. Cubre el período entero de
 * cualquier plan mensual, que es lo que miran el mostrador y el portal; lo
 * anterior llega por su lado, sin que nadie lo espere.
 */
const DIAS_DE_RESERVAS = 45

export function corteDeReservas(): string {
  return addDays(hoyISO(), -DIAS_DE_RESERVAS)
}

const COLUMNAS_DE_RESERVA =
  '*, students(name), class_sessions(title, discipline, start_time, teachers(name))'

function aReserva(
  // Lo que infiere el cliente de Supabase sin tipos generados.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  r: Record<string, any>,
  nombreDe: (id: string) => string = () => '—'
): Reservation {
  const cls = r.class_sessions as {
    title: string
    discipline: string
    start_time: string
    teachers: { name: string } | null
  } | null
  return {
    id: r.id,
    studentId: r.student_id,
    studentName: (r.students as { name: string } | null)?.name ?? nombreDe(r.student_id),
    classId: r.class_id,
    className: cls?.title ?? '—',
    date: r.date,
    time: cls?.start_time?.slice(0, 5) ?? '',
    status: r.status,
    discipline: (cls?.discipline ?? 'Pilates Reformer') as Discipline,
    teacherName: cls?.teachers?.name ?? '—',
    // Las tres salen del select('*') de arriba, así que llegan solas
    // cuando la migración corre y quedan en undefined mientras no.
    cancelKind: r.cancel_kind ?? null,
    membershipId: r.membership_id ?? null,
    recoversReservationId: r.recovers_reservation_id ?? null,
    overrideReason: r.override_reason ?? null,
  }
}

/** Las reservas de antes del corte, enteras. Falla en vez de devolver una parte. */
export async function fetchReservasAnteriores(corte: string): Promise<Reservation[]> {
  const { data, error } = await traerTodo((desde, hasta) =>
    supabase
      .from('reservations')
      .select(COLUMNAS_DE_RESERVA, { count: 'exact' })
      .lt('date', corte)
      .order('date', { ascending: false })
      .order('id')
      .range(desde, hasta)
  )
  if (error) throw error
  return (data ?? []).map((r) => aReserva(r))
}

/**
 * Si Mercado Pago está conectado, sin leer el token.
 *
 * La tabla la lee solo el admin (0008), y con razón: el token no tiene
 * por qué viajar al navegador de recepción. Pero una consulta sin
 * permiso devuelve CERO FILAS, no un error, así que preguntando por la
 * tabla el sistema concluía "no está configurado" y le escondía a
 * recepción botones que el servidor le habría aceptado. La función de la
 * 0032 contesta el sí o el no sin mostrar el dato.
 */
async function mercadoPagoConfigurado(): Promise<boolean> {
  try {
    const { data, error } = await supabase.rpc('mp_configurado')
    if (!error) return !!data
    // PGRST202 = falta la 0032. Se cae al camino viejo, que anda para el
    // admin y deja a recepción como estaba.
    const { data: mpSetting } = await supabase
      .from('app_settings')
      .select('value')
      .eq('key', 'mp_access_token')
      .maybeSingle()
    return !!mpSetting?.value
  } catch {
    return false
  }
}

/**
 * El estudio entero, con las reservas de `corte` en adelante.
 *
 * TODAS las consultas salen juntas. Hasta el 28/12 la mitad esperaba a la
 * otra en fila —datos médicos, catálogos, turnos fijos, excepciones,
 * Mercado Pago, salas—: siete viajes de un cuarto de segundo cada uno, y
 * otra vez en cada guardado, porque todo guardado recarga. Ninguna usa lo
 * que trajo otra; si se suma una, va en alguna de las dos listas y no con
 * un `await` suelto más abajo.
 */
export async function fetchStudioData(corte: string): Promise<StudioData> {
  // La ventana de los cupos: la semana en curso, que es lo que muestran la
  // agenda y el tablero.
  const semanaDesde = mondayOf()
  const semanaHasta = addDays(semanaDesde, 6)

  // Las excepciones de un rango corto alrededor de hoy: son excepciones, no
  // hace falta traerse el historial entero.
  const occDesde = addDays(hoyISO(), -30)
  const occHasta = addDays(hoyISO(), 60)

  const [
    [teachersRes, plansRes, studentsRes, membershipsRes, classesRes, reservationsRes, paymentsRes, revenueRes, cuposRes, privadoRes],
    [privRes, discRes, methodRes, settingsRes, permisosRes, turnosRes, occRes, occFeriadosRes, roomsRes, mpConfigured],
  ] = await Promise.all([
    Promise.all([
      supabase.from('teachers').select('*').eq('active', true).order('name'),
      supabase.from('plans').select('*').eq('active', true).order('price'),
      supabase.from('students').select('*').eq('active', true).order('name'),
      supabase.from('memberships').select('*, plans(name)').order('end_date', { ascending: false }),
      supabase.from('class_sessions').select('*, teachers(name)').eq('active', true).order('start_time'),
      // Las dos que crecen todos los días van por páginas: la base corta en
      // 1000 filas sin avisar (ver lib/paginado.ts).
      traerTodo((desde, hasta) =>
        supabase
          .from('reservations')
          .select(COLUMNAS_DE_RESERVA, { count: 'exact' })
          .gte('date', corte)
          .order('date', { ascending: false })
          .order('id')
          .range(desde, hasta)
      ),
      traerTodo((desde, hasta) =>
        supabase
          .from('payments')
          .select('*, students(name)', { count: 'exact' })
          .order('due_date', { ascending: false })
          .order('id')
          .range(desde, hasta)
      ),
      supabase.from('monthly_revenue').select('*'),
      // Cuántas hay anotadas en cada clase, contado por la base.
      //
      // `class_occupancy` (0005) es una vista SIN `security_invoker`, así
      // que corre con los permisos del dueño y cuenta TODAS las reservas,
      // no sólo las que quien pregunta puede leer. Es la misma vista con
      // la que el portal de la clienta muestra "8 lugares libres" sin
      // enterarse de quién ocupa los otros.
      //
      // Hasta acá el cupo se derivaba de la lista de reservas que volvía
      // en este mismo paquete, y eso funcionaba sólo porque todos los
      // roles leían todas las reservas. En el momento en que un rol ve
      // menos —la profesora con `reservas.ver.propio`— esa cuenta pasa a
      // mentir: las clases de la otra profesora aparecerían en 0/8. Un
      // cupo equivocado es peor que un cupo escondido; con este número la
      // grilla sigue diciendo la verdad para todos.
      supabase
        .from('class_occupancy')
        .select('class_id, date, confirmed, waitlist')
        .gte('date', semanaDesde)
        .lte('date', semanaHasta),
      // El DNI y las notas laborales de las profesoras (0061). Viven
      // aparte de `teachers` porque esa tabla la lee cualquiera logueado
      // y las políticas filtran filas, no columnas. Sin
      // `personal.ver` esto vuelve con CERO FILAS —no con un error—, y
      // los dos campos quedan vacíos: es lo mismo que veía quien no
      // tenía acceso antes, y el formulario sólo se le abre a quien puede.
      supabase.from('teacher_private').select('teacher_id, dni, notas_laborales'),
    ]),
    Promise.all([
      // Datos sensibles de la ficha (0008).
      supabase.from('student_private').select('*'),
      // Catálogos configurables (0011).
      supabase.from('disciplines').select('*').eq('active', true).order('sort_order').order('name'),
      supabase.from('payment_methods').select('*').order('sort_order'),
      supabase.from('studio_settings').select('*').order('group_key').order('sort_order'),
      supabase.rpc('mis_permisos'),
      // Los turnos fijos (0048).
      supabase
        .from('turnos_fijos')
        .select('*')
        .neq('estado', 'liberado')
        .order('day_of_week')
        .order('start_time'),
      supabase
        .from('class_occurrences')
        .select('*, teachers(name)')
        .gte('date', occDesde)
        .lte('date', occHasta),
      // Los feriados se cargan con meses de anticipación (vacaciones de
      // enero en octubre): sin esto, más allá de los 60 días la Agenda y el
      // portal ofrecerían reservar una clase que la base después rechaza.
      // Sólo las del feriado, que son pocas; sin la 0093 la columna no
      // existe, la consulta falla y no se suma nada.
      supabase
        .from('class_occurrences')
        .select('*, teachers(name)')
        .gt('date', occHasta)
        .not('feriado_id', 'is', null),
      // Salas (0004).
      supabase.from('rooms').select('id, name').eq('active', true).order('name'),
      mercadoPagoConfigurado(),
    ]),
  ])

  // Antes acá había un throw con el primer error, y eso convertía el
  // problema de UNA tabla en la pantalla de error total. Ahora cada
  // colección aporta lo que pudo traer y el resto sigue andando.
  const colecciones: Array<[string, { error: unknown }]> = [
    ['teachers', teachersRes], ['plans', plansRes], ['students', studentsRes],
    ['memberships', membershipsRes], ['classes', classesRes],
    ['reservations', reservationsRes], ['payments', paymentsRes],
    ['monthlyRevenue', revenueRes],
  ]
  const fallaron = colecciones.filter(([, r]) => r.error).map(([k]) => k)

  // Si falló TODO, no es un problema de permisos: es la sesión o la
  // conexión, y ahí sí conviene el cartel de error. Se compara contra el
  // total real y no contra un número escrito a mano, que se desactualiza
  // en cuanto alguien suma una colección.
  if (fallaron.length === colecciones.length) {
    throw (teachersRes.error ?? new Error('No se pudieron cargar los datos'))
  }

  // Datos sensibles de la ficha (tabla aparte desde 0008; RLS: staff y la
  // propia alumna). Para el profesor viene vacío; si la migración no corrió
  // todavía, los campos siguen llegando en students.
  const privateMap = new Map<
    string,
    {
      medicalNotes?: string
      emergencyContact?: string
      lesiones?: string
      embarazo?: string
      cirugias?: string
      medicacion?: string
    }
  >()
  for (const p of privRes.data ?? []) {
    privateMap.set(p.student_id, {
      medicalNotes: p.medical_notes || undefined,
      emergencyContact: p.emergency_contact || undefined,
      // Los cuatro de la 0050. Llegan con el select('*') y quedan en
      // undefined mientras la migración no haya corrido.
      lesiones: p.lesiones || undefined,
      embarazo: p.embarazo || undefined,
      cirugias: p.cirugias || undefined,
      medicacion: p.medicacion || undefined,
    })
  }

  // ── Catálogos configurables (migración 0011) ────────────────────────────
  // Tolerantes: si la migración todavía no corrió, el sistema sigue andando
  // con los valores por defecto que tenía escritos en el código.
  let disciplines: DisciplineItem[] = []
  let paymentMethods: PaymentMethod[] = []
  let settings: Settings = {}
  let settingsMeta: StudioSetting[] = []
  let permisos: string[] = []
  let occurrences: ClassOccurrence[] = []
  let turnosFijos: FixedSlot[] = []
  try {
    permisos = (permisosRes.data as string[] | null) ?? []

    // Los turnos fijos van en su propio try: la vista no existe hasta que
    // la 0048 corra, y el sistema entero tiene que seguir andando igual
    // hasta entonces.
    try {
      turnosFijos = (turnosRes.data ?? []).map((t) => ({
        id: t.id,
        studentId: t.student_id,
        studentName: t.student_name ?? '—',
        classId: t.class_id,
        classTitle: t.class_title ?? '—',
        discipline: (t.discipline ?? '') as Discipline,
        dayOfWeek: t.day_of_week,
        time: t.start_time?.slice(0, 5) ?? '',
        capacity: t.capacity ?? 0,
        room: t.room ?? '',
        estado: t.estado,
        desde: t.desde,
        motivo: t.motivo ?? null,
        prioridadHasta: t.prioridad_hasta ?? null,
        conPrioridad: !!t.con_prioridad,
      }))
    } catch {
      // sin la 0048: el sistema anda igual, sin turnos fijos
    }

    const occFeriados = occFeriadosRes.error ? [] : occFeriadosRes.data ?? []
    occurrences = [...(occRes.data ?? []), ...occFeriados].map((o) => ({
      id: o.id,
      classId: o.class_id,
      date: o.date,
      status: o.status,
      teacherId: o.teacher_id,
      teacherName: (o.teachers as { name: string } | null)?.name ?? '',
      startTime: o.start_time ? String(o.start_time).slice(0, 5) : null,
      capacity: o.capacity,
      reason: o.reason ?? '',
      feriadoId: o.feriado_id ?? null,
    }))
    disciplines = (discRes.data ?? []).map((d) => ({
      id: d.id,
      name: d.name,
      color: d.color,
      bgColor: d.bg_color,
      textColor: d.text_color,
      blurb: d.blurb ?? '',
      sortOrder: d.sort_order,
    }))
    paymentMethods = (methodRes.data ?? []).map((m) => ({
      code: m.code,
      name: m.name,
      isManual: m.is_manual,
      // ?? 0 mientras la 0028 no haya corrido: sin ajuste, el precio de lista.
      ajustePct: Number(m.ajuste_pct ?? 0),
      defaultAccountId: m.default_account_id ?? null,
      active: m.active,
      sortOrder: m.sort_order,
    }))
    settingsMeta = (settingsRes.data ?? []).map((r) => ({
      key: r.key,
      value: r.value,
      kind: r.kind,
      options: r.options ?? [],
      label: r.label,
      help: r.help ?? '',
      group: r.group_key,
      sortOrder: r.sort_order,
      isPublic: r.is_public,
      soloAdmin: r.solo_admin ?? false,
      // ?? true: si la 0024 no corrió, la columna no viene y todo rige,
      // que es exactamente lo que pasaba antes de que existiera la marca.
      rige: r.rige ?? true,
      encendible: r.encendible ?? false,
    }))
    settings = Object.fromEntries(settingsMeta.map((r) => [r.key, r.value]))
  } catch {
    // sin catálogos: valores por defecto
  }
  const warningDays = settingNum(settings, 'expiry_warning_days', EXPIRY_WARNING_DAYS)

  // Qué clave gobierna cada colección (migración 0013). Se deriva del
  // permiso y no del resultado vacío, porque una tabla sin filas y una
  // tabla vedada llegan igual.
  const CLAVE_POR_COLECCION: Record<string, string> = {
    students: 'alumnos.ver',
    memberships: 'membresias.ver',
    reservations: 'reservas.ver',
    payments: 'finanzas.ver',
    monthlyRevenue: 'finanzas.ver',
  }
  const denied = permisos.length
    ? [
        ...new Set([
          ...Object.entries(CLAVE_POR_COLECCION)
            .filter(([, clave]) => !permisos.includes(clave))
            .map(([coleccion]) => coleccion),
          ...fallaron,
        ]),
      ]
    : fallaron

  // Sin `personal.ver` esto llega vacío, y los dos campos quedan en ''.
  const privados = new Map<string, { dni: string; notasLaborales: string }>()
  for (const r of (privadoRes.data ?? []) as Array<{
    teacher_id: string
    dni: string | null
    notas_laborales: string | null
  }>) {
    privados.set(r.teacher_id, {
      dni: r.dni ?? '',
      notasLaborales: r.notas_laborales ?? '',
    })
  }

  const teachers: Teacher[] = (teachersRes.data ?? []).map((t) => ({
    id: t.id,
    name: t.name,
    avatar: initials(t.name),
    disciplines: t.disciplines as Discipline[],
    phone: t.phone,
    email: t.email,
    color: t.color,
    // ?? null mientras la 0012 no haya corrido
    userId: t.user_id ?? null,
    // La ficha laboral (0053), partida en dos desde la 0061: las fechas
    // siguen en `teachers` —`fecha_baja` la usan `liquidacion()` y
    // `sesiones_dictadas()` por dentro— y el DNI y las notas vienen de la
    // satélite, que no todos leen.
    laboral: {
      fechaIngreso: t.fecha_ingreso ?? null,
      fechaBaja: t.fecha_baja ?? null,
      dni: privados.get(t.id)?.dni ?? '',
      notasLaborales: privados.get(t.id)?.notasLaborales ?? '',
    },
  }))

  const plans: Plan[] = (plansRes.data ?? []).map((p) => ({
    id: p.id,
    name: p.name,
    price: Number(p.price),
    classCount: p.class_count,
    // ?? 0 mientras la 0025 no haya corrido
    weeklyFrequency: p.weekly_frequency ?? 0,
    durationDays: p.duration_days,
    durationMonths: p.duration_months ?? 0,
    disciplines: p.disciplines as Discipline[],
    description: p.description,
    color: p.color,
    popular: p.popular,
    isTrial: p.is_trial,
  }))

  // Cuáles planes son pases de prueba, para que el estado derivado lo sepa.
  // Se arma del catálogo que ya se trajo y no de una columna en la
  // membresía: el plan es el que define si algo es un pase, y si mañana el
  // estudio marca uno más, las membresías que ya existen lo heredan solas.
  const planesDePrueba = new Set(plans.filter((p) => p.isTrial).map((p) => p.id))

  const memberships: Membership[] = (membershipsRes.data ?? []).map((m) => ({
    id: m.id,
    studentId: m.student_id,
    planId: m.plan_id,
    planName: (m.plans as { name: string } | null)?.name ?? '',
    startDate: m.start_date,
    endDate: m.end_date,
    classesTotal: m.classes_total,
    classesUsed: m.classes_used,
    status: deriveMembershipStatus(
      m.status,
      m.end_date,
      warningDays,
      m.start_date,
      planesDePrueba.has(m.plan_id)
    ),
    price: Number(m.price),
    autoRenew: m.auto_renew ?? true,
    // Llega solo con el select('*'), y queda en undefined mientras la
    // 0047 no haya corrido.
    endDateMotivo: m.end_date_motivo ?? null,
  }))

  // A cada cliente se le adjunta LA QUE CUBRE HOY, y si ninguna la cubre,
  // la de end_date más alto: la que tenga encolada si pagó adelantado, o la
  // última que se le venció.
  //
  // Antes era "la más reciente", que con la consulta ordenada por end_date
  // desc alcanzaba. Desde la 0036 no: el pago anticipado se encola en vez
  // de solaparse, así que el end_date más alto puede ser de una membresía
  // que arranca el mes que viene, y la ficha mostraría esa. La base elige
  // con el mismo criterio (membresia_para, 0036), y las dos tienen que
  // decir lo mismo o el mostrador informa un saldo que el motor no usa.
  const hoy = hoyISO()
  // Las mismas condiciones que membresia_para: activa, y la fecha entre
  // inicio y fin. El estado derivado dice 'suspendida' solo cuando la fila
  // lo dice —la columna admite 'activa' o 'suspendida', nada más—, así que
  // descartarlo es el mismo filtro que el `status = 'activa'` de la función.
  // Una suspendida no compite, porque el motor no la va a elegir para
  // descontar; pero puede quedar como último recurso abajo, que es lo que
  // hace que un cliente con una sola membresía suspendida siga mostrando la
  // suya en vez de parecer que nunca compró nada.
  const cubreHoy = (m: Membership) => cubreLaFecha(m, hoy)
  const latestMembership = new Map<string, Membership>()
  for (const m of memberships) {
    const previa = latestMembership.get(m.studentId)
    if (!previa) {
      latestMembership.set(m.studentId, m)
      continue
    }
    // La que cubre hoy manda. Entre dos que cubren hoy —posible desde la
    // 0037, que dejó a los pases de prueba arrancar el día que se compran en
    // vez de encolarse— desempata `ordenDeCobro`, que es el criterio de
    // `membresia_para`: primero la que tiene clases, y entre esas la que
    // primero se pierde. Acá decía "igual que membresia_para" y comparaba
    // sólo el `end_date`, así que un pase agotado le ganaba al plan que la
    // base ya estaba usando.
    if (cubreHoy(m) && (!cubreHoy(previa) || ordenDeCobro(m, previa) < 0)) {
      latestMembership.set(m.studentId, m)
      continue
    }
    if (cubreHoy(previa)) continue

    // Si NINGUNA cubre hoy, queda elegir la menos equivocada, y acá había
    // un agujero que abrió la 0069: una cancelada podía ganar sólo por
    // venir primero en la lista. La ficha mostraba "FE FLOW · Cancelada ·
    // 8 disponibles" mientras el cartel de arriba anunciaba el período
    // correcto que arranca el mes que viene. Dos verdades distintas en la
    // misma pantalla, y la de la tarjeta prometía clases que la base no
    // deja usar.
    const viva = (x: Membership) => x.status !== 'cancelada'
    if (viva(m) && !viva(previa)) {
      latestMembership.set(m.studentId, m)
      continue
    }
    // Entre dos que no cubren hoy y ninguna está cancelada, la que arranca
    // antes: es la próxima que va a regir, y es la que el estudio quiere
    // ver. Entre dos canceladas, la más reciente.
    if (viva(m) === viva(previa) && m.startDate < previa.startDate) {
      latestMembership.set(m.studentId, m)
    }
  }

  const students: Student[] = (studentsRes.data ?? []).map((s) => ({
    id: s.id,
    name: s.name,
    avatar: initials(s.name),
    email: s.email,
    phone: s.phone,
    dni: s.dni,
    birthdate: s.birthdate ?? '',
    joinDate: s.join_date,
    role: 'alumno',
    membership: latestMembership.get(s.id),
    observations: s.observations ?? undefined,
    medicalNotes: privateMap.get(s.id)?.medicalNotes,
    lesiones: privateMap.get(s.id)?.lesiones,
    embarazo: privateMap.get(s.id)?.embarazo,
    cirugias: privateMap.get(s.id)?.cirugias,
    medicacion: privateMap.get(s.id)?.medicacion,
    emergencyContact: privateMap.get(s.id)?.emergencyContact,
    userId: s.user_id ?? null,
    // `select('*')`, así que antes de la 0067 la columna no viene y esto
    // queda en null: la pantalla esconde la credencial en vez de inventar
    // un número.
    memberNo: s.member_no ?? null,
  }))

  const studentName = (id: string) => students.find((s) => s.id === id)?.name ?? '—'

  const reservations: Reservation[] = (reservationsRes.data ?? []).map((r) =>
    aReserva(r, studentName)
  )

  // Cupos de la semana actual por clase (confirmadas + asistencias)
  const weekStart = semanaDesde
  const weekEnd = semanaHasta

  // Lo que dijo la base, sumado por clase dentro de la semana. Se suma en
  // vez de tomar la fila del día para reproducir exactamente lo que hacía
  // la cuenta anterior: una clase regular tiene una sola fecha en la
  // semana, pero una especial puede tener la suya fuera del rango y ahí
  // las dos dan cero.
  //
  // Si la vista no contesta —no existe, o el día que alguien le ponga
  // `security_invoker`— el mapa queda vacío y abajo se cae a la cuenta
  // vieja. Eso no es un modo degradado silencioso: la cuenta vieja es la
  // correcta mientras el rol lea todas las reservas, que es el caso de
  // recepción y del admin.
  const cupos = new Map<string, { confirmed: number; waitlist: number }>()
  for (const row of (cuposRes.data ?? []) as Array<{
    class_id: string
    date: string
    confirmed: number | string
    waitlist: number | string
  }>) {
    const previo = cupos.get(row.class_id) ?? { confirmed: 0, waitlist: 0 }
    cupos.set(row.class_id, {
      confirmed: previo.confirmed + Number(row.confirmed),
      waitlist: previo.waitlist + Number(row.waitlist),
    })
  }
  const hayCupos = (cuposRes.data ?? []).length > 0 || !cuposRes.error
  const classes: ClassSession[] = (classesRes.data ?? []).map((c) => {
    // Las especiales tienen su propia fecha; las regulares caen en el día
    // de la semana que les toca (migración 0017).
    const classDate = c.date ?? addDays(weekStart, c.day_of_week)
    const ofWeek = reservations.filter(
      (r) => r.classId === c.id && r.date >= weekStart && r.date <= weekEnd
    )
    return {
      id: c.id,
      title: c.title,
      discipline: c.discipline as Discipline,
      teacherId: c.teacher_id,
      teacherName: (c.teachers as { name: string } | null)?.name ?? '—',
      dayOfWeek: c.day_of_week,
      time: c.start_time.slice(0, 5),
      durationMinutes: c.duration_minutes,
      capacity: c.capacity,
      enrolled: hayCupos
        ? cupos.get(c.id)?.confirmed ?? 0
        : ofWeek.filter((r) => r.status === 'confirmada' || r.status === 'asistió').length,
      waitlist: hayCupos
        ? cupos.get(c.id)?.waitlist ?? 0
        : ofWeek.filter((r) => r.status === 'lista de espera').length,
      room: c.room,
      color: c.color ?? '#847164',
      kind: (c.kind ?? 'regular') as ClassSession['kind'],
      date: c.date ?? '',
      description: c.description ?? '',
      level: c.level ?? '',
      price: c.price === null || c.price === undefined ? null : Number(c.price),
      requirements: c.requirements ?? '',
      bookable: c.bookable ?? true,
      // fecha concreta de esta clase en la semana actual (para reservar)
      weekDate: classDate,
    } as ClassSession & { weekDate: string }
  })

  const payments: Payment[] = (paymentsRes.data ?? []).map((p) => {
    // ?? null mientras la 0041 no haya corrido: sin la columna no hay
    // ofertas de renovación, y cada cuota pendiente es deuda como antes.
    const renueva: string | null = p.renueva_membresia_id ?? null
    return {
      id: p.id,
      studentId: p.student_id,
      studentName: (p.students as { name: string } | null)?.name ?? studentName(p.student_id),
      membershipId: p.membership_id ?? '',
      planName: p.concept,
      amount: Number(p.amount),
      date: p.paid_date ?? '',
      paidAt: p.paid_at ?? null,
      createdAt: p.created_at ?? undefined,
      dueDate: p.due_date,
      status: derivePaymentStatus(p.status, p.due_date, renueva),
      method: p.method ?? undefined,
      receiptNumber: p.receipt_number,
      mpLink: p.mp_link ?? null,
      renuevaMembresiaId: renueva,
      // Nulo en los cobros de antes de la 0079 y mientras no corra.
      precioLista: p.precio_lista == null ? null : Number(p.precio_lista),
      // Los tres, nulos mientras su migración no corra (0079, 0083).
      origen: p.origen ?? null,
      reservaId: p.reserva_id ?? null,
      promocionId: p.promocion_id ?? null,
      reabrePagoId: p.reabre_pago_id ?? null,
    }
  })

  // Vacío si aún no corrió la migración 0004.
  const rooms: Room[] = (roomsRes.data ?? []).map((r) => ({ id: r.id, name: r.name }))

  const monthlyRevenue: MonthlyRevenue[] = (revenueRes.data ?? [])
    .slice(-6)
    .map((r) => {
      const [, month] = (r.month as string).split('-').map(Number)
      return { month: MONTH_LABELS[month - 1] ?? r.month, amount: Number(r.amount) }
    })

  const alerts = buildAlerts(students, memberships, payments, classes)

  return {
    teachers, plans, students, memberships, classes, reservations, payments,
    monthlyRevenue, alerts, rooms, occurrences, disciplines, paymentMethods, permisos, denied, settings, settingsMeta, turnosFijos,
    mpConfigured,
    reservasDesde: corte,
  }
}

function buildAlerts(
  students: Student[],
  memberships: Membership[],
  payments: Payment[],
  classes: ClassSession[]
): Alert[] {
  const alerts: Alert[] = []
  const name = (id: string) => students.find((s) => s.id === id)?.name
  const today = hoyISO()

  for (const m of memberships) {
    // Solo la que la ficha muestra como suya genera alerta: la que cubre
    // hoy, o la de end_date más alto si ninguna la cubre —que es la que
    // dispara el aviso de vencida de acá abajo—. No es "la más reciente"
    // desde el encolado de la 0036: una que arranca el mes que viene no
    // tiene por qué avisar nada todavía, y de hecho su estado 'futura' no
    // entra en ninguna de las tres ramas.
    if (students.find((s) => s.id === m.studentId)?.membership?.id !== m.id) continue
    if (m.status === 'vencida' && m.endDate >= addDays(today, -30)) {
      alerts.push({
        id: `mv-${m.id}`, type: 'danger',
        message: `Membresía vencida el ${m.endDate}`,
        studentId: m.studentId, studentName: name(m.studentId),
      })
    } else if (m.status === 'por vencer') {
      alerts.push({
        id: `mp-${m.id}`, type: 'warning',
        message: `Membresía vence el ${m.endDate}`,
        studentId: m.studentId, studentName: name(m.studentId),
      })
    } else if (
      m.status === 'activa' &&
      m.classesTotal - m.classesUsed <= 1 &&
      // "Solo le queda 1 clase" sobre un plan de UNA clase no es quedarse
      // corto: es no haberla usado todavía. Sin esta condición, sacar el
      // pase de prueba de 'por vencer' lo manda derecho a esta rama y el
      // tablero se vuelve a llenar, ahora de otro color: cada pase nacería
      // con su alerta el día que se asigna. Quedarse SIN clases (left = 0)
      // sí es noticia para cualquier plan, incluido un pase usado.
      (m.classesTotal - m.classesUsed === 0 || m.classesTotal > 1)
    ) {
      const left = m.classesTotal - m.classesUsed
      alerts.push({
        id: `mc-${m.id}`, type: 'warning',
        message: left === 0 ? 'No le quedan clases disponibles' : 'Solo le queda 1 clase disponible',
        studentId: m.studentId, studentName: name(m.studentId),
      })
    }
  }

  for (const p of payments) {
    // La oferta de renovación queda afuera: no es plata que alguien deba,
    // así que no hay a quién reclamarle. Se pregunta explícito y no se
    // confía en que su estado nunca sea 'vencido': el día que la derivación
    // cambie, esta alerta de cobranza no tiene que volver con ella.
    if (esOferta(p)) continue
    if (p.status === 'vencido') {
      alerts.push({
        id: `pv-${p.id}`, type: 'danger',
        message: `Pago vencido desde ${p.dueDate} — $${p.amount.toLocaleString('es-AR')}`,
        studentId: p.studentId, studentName: p.studentName,
      })
    }
  }

  for (const c of classes) {
    if (c.enrolled >= c.capacity && c.waitlist > 0) {
      alerts.push({
        id: `cf-${c.id}`, type: 'info',
        message: `Clase ${c.title} completa — ${c.waitlist} en lista de espera`,
      })
    }
  }

  return alerts.slice(0, 12)
}

// ---------------------------------------------------------------
// Mutaciones (Fase 1: operación manual del estudio)
// ---------------------------------------------------------------
export interface NewStudentInput {
  name: string
  email: string
  phone: string
  dni: string
  birthdate?: string
  observations?: string
  medicalNotes?: string
  /**
   * Quién avisar si le pasa algo en clase. La columna existe desde la
   * 0008 y hasta el 15/09 **nadie la escribía ni la mostraba**: se leía
   * en `fetchStudioData` y ahí moría. Vive en `student_private` con las
   * notas médicas, así que el profesor no la ve — que es una decisión a
   * revisar, porque en una emergencia el profesor es quien está.
   */
  emergencyContact?: string
  /** Los cuatro campos de salud de la 0050 */
  lesiones?: string
  embarazo?: string
  cirugias?: string
  medicacion?: string
  planId?: string
  /** Desde qué día rige el plan elegido en el alta. Por defecto, hoy. */
  planDesde?: string
  /**
   * El id de la ficha, elegido por el formulario una vez y no por la base.
   *
   * Es lo que hace inofensivo reintentar: si el insert llegó y la
   * respuesta se perdió —wifi flojo en el mostrador—, el error es de red,
   * no hay forma de saber que la ficha existe, y el segundo clic creaba
   * otra. Con el mismo id, el segundo insert choca con la clave primaria
   * y el alta sigue sobre la ficha que ya estaba.
   */
  id?: string
}

/**
 * Lo médico vive en student_private (0008, el profesor no lo lee).
 *
 * El error sube: antes caía a students.medical_notes, una columna que la
 * migración 0008 eliminó, así que el fallback fallaba en silencio y la
 * nota se perdía sin avisar.
 */
async function savePrivateData(
  studentId: string,
  datos: {
    medicalNotes?: string
    emergencyContact?: string
    lesiones?: string
    embarazo?: string
    cirugias?: string
    medicacion?: string
  }
): Promise<void> {
  // Solo lo que vino. Un `upsert` con la columna ausente no la pisa, así
  // que editar la ficha sin traer las notas médicas ya no las borra — el
  // modo de falla que la 0008 tuvo y que costó notas reales.
  const fila: Record<string, unknown> = {
    student_id: studentId,
    updated_at: new Date().toISOString(),
  }
  if (datos.medicalNotes !== undefined) fila.medical_notes = datos.medicalNotes
  if (datos.emergencyContact !== undefined) fila.emergency_contact = datos.emergencyContact
  if (datos.lesiones !== undefined) fila.lesiones = datos.lesiones
  if (datos.embarazo !== undefined) fila.embarazo = datos.embarazo
  if (datos.cirugias !== undefined) fila.cirugias = datos.cirugias
  if (datos.medicacion !== undefined) fila.medicacion = datos.medicacion
  if (Object.keys(fila).length === 2) return

  const { error } = await supabase.from('student_private').upsert(fila)

  // 42703 = la 0050 no corrió. Se reintenta sin los cuatro campos nuevos
  // en vez de perder la edición entera: guardar las notas médicas no
  // puede depender de una migración que agrega otra cosa.
  if (error?.code === '42703') {
    for (const c of ['lesiones', 'embarazo', 'cirugias', 'medicacion']) delete fila[c]
    if (Object.keys(fila).length === 2) return
    const { error: e2 } = await supabase.from('student_private').upsert(fila)
    if (e2) throw errorDeLaBase(e2, 'No se pudieron guardar los datos reservados')
    return
  }
  if (error) throw errorDeLaBase(error, 'No se pudieron guardar los datos reservados')
}

const PAYMENT_GRACE_DAYS = 5

/**
 * El alta quedó a medias: la ficha se guardó y un paso de después no.
 *
 * Existe para que la pantalla sepa que NO tiene que volver a crearla. El
 * alta son tres escrituras sueltas —la ficha, sus datos reservados y la
 * membresía con su cuota—, y un error en la segunda o la tercera llegaba
 * al formulario igual que uno en la primera: con el botón de crear
 * todavía activo. Apretarlo de nuevo, que es lo que cualquiera hace ante
 * un cartel de error, creaba otra ficha de la misma clienta, y la base no
 * lo frena porque no hay unicidad por DNI ni por mail.
 */
export class AltaIncompleta extends Error {
  constructor(
    public readonly studentId: string,
    mensaje: string
  ) {
    super(mensaje)
    this.name = 'AltaIncompleta'
  }
}

/**
 * Devuelve el id de la ficha creada, que es lo que hace falta para
 * seguir: el alta puede terminar creándole el acceso, y para eso hay que
 * poder nombrar la ficha que se acaba de guardar.
 *
 * Si la ficha se guardó y lo de después no, tira `AltaIncompleta` con su
 * id en vez de un error pelado.
 */
export async function createStudent(
  input: NewStudentInput,
  plans: Plan[],
  settings: Settings = {}
  // Devuelve también la cuota, para que el alta pueda cobrarla en el acto
  // (pedido del estudio del 17/09). `paymentId` es null si no se asignó
  // plan o si el plan es gratuito.
): Promise<{ id: string; paymentId: string | null }> {
  const { data: student, error } = await supabase
    .from('students')
    .insert({
      ...(input.id ? { id: input.id } : {}),
      name: input.name,
      email: input.email,
      phone: input.phone,
      dni: input.dni,
      birthdate: input.birthdate || null,
      observations: input.observations || null,
    })
    .select()
    .single()
  // El choque con la clave primaria es el reintento de un insert que sí
  // entró: la ficha ya existe con este id y lo que no llegó a correr es lo
  // de abajo, así que se sigue desde ahí. Se mira `students_pkey` y no
  // sólo el código, porque 23505 también es el de la credencial duplicada.
  const yaEstaba =
    !!input.id && error?.code === '23505' && /students_pkey/.test(error.message ?? '')
  if (error && !yaEstaba) throw error
  const id = yaEstaba ? (input.id as string) : (student.id as string)
  const motivo = (err: unknown) => (err instanceof Error ? err.message : 'error desconocido')

  try {
    await savePrivateData(id, {
      medicalNotes: input.medicalNotes || undefined,
      emergencyContact: input.emergencyContact || undefined,
      lesiones: input.lesiones || undefined,
      embarazo: input.embarazo || undefined,
      cirugias: input.cirugias || undefined,
      medicacion: input.medicacion || undefined,
    })
  } catch (err) {
    throw new AltaIncompleta(
      id,
      `La ficha se creó, pero los datos de salud y el contacto de emergencia no se guardaron (${motivo(err)}).` +
        (input.planId ? ' El plan tampoco se asignó.' : '')
    )
  }

  let paymentId: string | null = null
  if (input.planId) {
    try {
      paymentId = await assignMembership(id, input.planId, plans, settings, input.planDesde)
    } catch (err) {
      // "No se terminó de asignar" y no "no se asignó": la membresía y su
      // cuota son dos inserts, y si cayó el segundo la membresía existe
      // sin cuota. Asignarla de nuevo sin mirar le encolaría otro período.
      throw new AltaIncompleta(
        id,
        `La ficha se creó, pero el plan no se terminó de asignar (${motivo(err)}). Mirá su ficha antes de asignarlo de nuevo.`
      )
    }
  }

  return { id, paymentId }
}

export async function updateStudent(id: string, input: Omit<NewStudentInput, 'planId'>): Promise<void> {
  const { error } = await supabase
    .from('students')
    .update({
      name: input.name,
      email: input.email,
      phone: input.phone,
      dni: input.dni,
      birthdate: input.birthdate || null,
      observations: input.observations || null,
    })
    .eq('id', id)
  if (error) throw error
  // Solo se toca si el formulario la trajo. Con permisos por rol, quien
  // edite una ficha sin poder ver lo médico manda undefined y la nota
  // queda intacta en vez de guardarse vacía.
  await savePrivateData(id, {
    medicalNotes: input.medicalNotes,
    emergencyContact: input.emergencyContact,
    lesiones: input.lesiones,
    embarazo: input.embarazo,
    cirugias: input.cirugias,
    medicacion: input.medicacion,
  })
}

/** Prende o apaga la renovación automática de una membresía. */
/**
 * Cancelar un período (0069).
 *
 * El motivo lo exige la base, no esta función: queda escrito en la cuota
 * que se anula. Devuelve qué se canceló y cuánta cuota se fue con ella,
 * para que la pantalla lo diga en vez de dar por hecho que salió bien.
 *
 * Si la cuota ya estaba cobrada, la base rechaza con su propio texto
 * —nombrando el comprobante— y eso es lo que hay que mostrar: la plata
 * que entró se devuelve desde Pagos.
 */
export async function cancelarMembresia(
  membershipId: string,
  motivo: string
): Promise<{ plan: string; desde: string; hasta: string; clasesUsadas: number; cuotaAnulada: number }> {
  const { data, error } = await supabase.rpc('cancelar_membresia', {
    p_id: membershipId,
    p_motivo: motivo,
  })
  if (error?.code === '42883' || error?.code === 'PGRST202') {
    throw new Error('Para cancelar una membresía falta correr la migración 0069.')
  }
  if (error) throw errorDeLaBase(error, 'No se pudo cancelar la membresía')
  const f = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | undefined
  return {
    plan: String(f?.plan ?? '—'),
    desde: String(f?.desde ?? ''),
    hasta: String(f?.hasta ?? ''),
    clasesUsadas: Number(f?.clases_usadas ?? 0),
    cuotaAnulada: Number(f?.cuota_anulada ?? 0),
  }
}

/**
 * Deshacer una asignación equivocada (0071).
 *
 * NO es cancelar. Cancelar deja el período en la historia con su motivo,
 * que es lo que corresponde cuando una clienta se va. Esto borra, y sólo
 * la base decide si se puede: sin clases usadas, sin reservas hechas
 * contra ese período y sin la cuota cobrada. Si algo de eso pasó,
 * rechaza con su texto y eso es lo que hay que mostrar.
 *
 * La cuota se va con el período. Hacerlo desde el navegador con un
 * `delete` la dejaría viva y sin período —`payments.membership_id` es
 * `on delete set null`—, o sea una deuda de algo que no existe.
 */
export async function eliminarMembresia(
  membershipId: string
): Promise<{ plan: string; desde: string; hasta: string; cuotasBorradas: number; montoBorrado: number }> {
  const { data, error } = await supabase.rpc('eliminar_membresia', { p_id: membershipId })
  if (error?.code === '42883' || error?.code === 'PGRST202') {
    throw new Error('Para deshacer una asignación falta correr la migración 0071.')
  }
  if (error) throw errorDeLaBase(error, 'No se pudo eliminar la membresía')
  const f = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | undefined
  return {
    plan: String(f?.plan ?? '—'),
    desde: String(f?.desde ?? ''),
    hasta: String(f?.hasta ?? ''),
    cuotasBorradas: Number(f?.cuotas_borradas ?? 0),
    montoBorrado: Number(f?.monto_borrado ?? 0),
  }
}

export async function setMembershipAutoRenew(membershipId: string, autoRenew: boolean): Promise<void> {
  const { error } = await supabase
    .from('memberships')
    .update({ auto_renew: autoRenew })
    .eq('id', membershipId)
  if (error) throw error
}

/**
 * Crea la membresía y deja generada la deuda (pago pendiente).
 *
 * `settings` va por parámetro y no se consulta acá adentro porque el
 * paquete del estudio ya los trae cargados: pedirlos de nuevo sería un
 * viaje a la base por cada alta. Con el objeto vacío cae al default, que es
 * lo mismo que hacía antes de que el parámetro existiera.
 */
/**
 * Hasta cuándo rige un plan que arranca tal día. Espeja `vigencia_hasta`
 * (0037): meses de calendario si el plan los tiene, y si no, días. El
 * último día es INCLUSIVE, son días de uso — arrancar el 29/09 con un
 * plan de un mes llega hasta el 28/10, no hasta el 29.
 *
 * Se repite acá para poder mostrar el período ANTES de asignar. La que
 * manda sigue siendo la base: esto es para que quien carga vea lo que va
 * a pasar, no para decidirlo.
 */
export function vigenciaHasta(desde: string, plan: Plan): string {
  if (plan.durationMonths > 0) {
    const [y, m, d] = desde.split('-').map(Number)
    // Postgres RECORTA el día al último del mes destino: 31/01 + 1 mes es
    // el 28/02, no el 3 de marzo. El Date de JS hace lo contrario —
    // desborda al mes siguiente— así que había que clampear a mano. Sin
    // esto la pantalla le mostraba al estudio un período que la base no
    // iba a guardar: arrancar el 31/08 decía "hasta el 30/09" cuando la
    // base pone 29/09.
    const mes = m - 1 + plan.durationMonths
    const ultimoDelMes = new Date(y, mes + 1, 0).getDate()
    const fin = new Date(y, mes, Math.min(d, ultimoDelMes))
    fin.setDate(fin.getDate() - 1)
    return localISO(fin)
  }
  return addDays(desde, plan.durationDays - 1)
}

export async function assignMembership(
  studentId: string,
  planId: string,
  plans: Plan[],
  settings: Settings = {},
  /**
   * Desde qué día rige. Por defecto hoy, que es el caso normal.
   *
   * Existe porque el estudio abre el 29/09 y necesita cargar esta semana
   * a las clientas que arrancan ese día (pedido del 22/09). El caso
   * general es el mismo: alguien que se anota el jueves y empieza el
   * lunes no tiene por qué perder cuatro días de vigencia.
   *
   * Ojo: si ya tiene un período vivo, el trigger `membresia_fechas`
   * ENCOLA y esta fecha se ignora. La pantalla lo dice antes de guardar.
   */
  desde?: string
  // Devuelve el id de la cuota que quedó pendiente, o null si el plan es
  // gratuito. Antes no devolvía nada y el alta no tenía cómo cobrarla sin
  // salir a buscarla: el que la crea es el único que sabe cuál es.
): Promise<string | null> {
  const plan = plans.find((p) => p.id === planId)
  if (!plan) throw new Error('Plan inexistente')

  // Las dos fechas las decide la base (trigger memberships_fechas, 0036 y
  // 0037): corre el inicio detrás de la mensualidad que le quede viva —los
  // pases de prueba no encolan ni empujan— y calcula el fin con
  // vigencia_hasta. Lo de acá viaja igual por una sola razón: si esas
  // migraciones no corrieron no hay trigger que pise nada y estos son los
  // valores que quedan escritos. Por eso cuenta como la rama de DÍAS de
  // vigencia_hasta —la única que puede regir sin la 0036, que es la que
  // trajo duration_months—: son días de USO y end_date es inclusivo, así
  // que 7 días arrancando el 20 llegan hasta el 26 y no hasta el 27.
  const start = desde || hoyISO()
  const { data: membership, error } = await supabase
    .from('memberships')
    .insert({
      student_id: studentId,
      plan_id: planId,
      start_date: start,
      // La base la recalcula con `vigencia_hasta`; esto es el respaldo
      // para cuando la 0036 no corrió, y ahora usa la misma cuenta.
      end_date: vigenciaHasta(start, plan),
      classes_total: plan.classCount,
      classes_used: 0,
      price: plan.price,
    })
    .select()
    .single()
  if (error) throw error

  if (plan.price > 0) {
    // El vencimiento se cuenta desde que arranca el período, no desde hoy:
    // con el encolado, un período pagado el 5/10 que empieza el 20/10 dejaba
    // la cuota vencida el 10/10, o sea que pagarla el día que la membresía
    // empieza ya figuraba como deuda atrasada en Pagos. El start_date que
    // vuelve del insert es el que puso el trigger; si la fila no volviera
    // con fecha, se cae a hoy, que es el arranque que se pidió.
    const inicio: string = membership?.start_date ?? start
    const desde = inicio > start ? inicio : start
    const { data: cuota, error: payError } = await supabase.from('payments').insert({
      student_id: studentId,
      membership_id: membership.id,
      concept: plan.name,
      amount: plan.price,
      // El plazo lo pone el estudio desde Configuración. Estaba escrito en
      // el código mientras el parámetro ya existía y nadie lo leía: la
      // estudio lo cambiaba y la cuota seguía venciendo a los cinco días.
      due_date: addDays(desde, settingNum(settings, 'payment_grace_days', PAYMENT_GRACE_DAYS)),
      status: 'pendiente',
    }).select('id').single()
    if (payError) throw payError
    return (cuota?.id as string) ?? null
  }
  return null
}

/**
 * Cambiar de plan desde hoy (0095): el período vigente termina ayer, el
 * plan nuevo arranca hoy y queda su cuota para cobrar. Todo lo decide la
 * base, en una sola transacción; acá sólo se llama y se traducen los
 * errores.
 */
export interface CambioDePlan {
  membresiaNueva: string
  cuota: string | null
  desde: string
  hasta: string
  clasesPerdidas: number
}

export async function cambiarPlanDesdeHoy(membresiaId: string, planId: string): Promise<CambioDePlan> {
  const { data, error } = await supabase.rpc('cambiar_plan_desde_hoy', {
    p_membresia: membresiaId,
    p_plan: planId,
  })
  if (error?.code === 'PGRST202' || error?.code === '42883') {
    throw new Error('Para cambiar de plan desde hoy falta correr la migración 0095.')
  }
  if (error) throw errorDeLaBase(error, 'No se pudo cambiar el plan')
  const f = (Array.isArray(data) ? data[0] : data) as Record<string, unknown>
  return {
    membresiaNueva: String(f.membresia_nueva),
    cuota: f.cuota == null ? null : String(f.cuota),
    desde: String(f.desde),
    hasta: String(f.hasta),
    clasesPerdidas: Number(f.clases_perdidas ?? 0),
  }
}

/** Lo que hizo la baja (0097), para decirlo con números al terminar. */
export interface BajaDeCliente {
  reservasCanceladas: number
  turnosLiberados: number
  ofertasAnuladas: number
  periodosCancelados: number
  deudaAnulada: number
  /** Períodos futuros ya cobrados: la baja no los toca y hay que avisarlo */
  periodosCobradosFuturos: number
}

/**
 * Dar de baja a un cliente (0097). Es una baja, no un borrado: la ficha
 * queda inactiva con su historia, y todo lo que ocupaba —reservas por
 * delante, turnos fijos— se libera en la misma transacción.
 */
export async function darDeBajaCliente(
  studentId: string,
  motivo: string,
  anularDeuda: boolean
): Promise<BajaDeCliente> {
  const { data, error } = await supabase.rpc('dar_de_baja_cliente', {
    p_student: studentId,
    p_motivo: motivo,
    p_anular_deuda: anularDeuda,
  })
  if (error?.code === 'PGRST202' || error?.code === '42883') {
    throw new Error('Para dar de baja falta correr la migración 0097.')
  }
  if (error) throw errorDeLaBase(error, 'No se pudo dar de baja')
  const f = (Array.isArray(data) ? data[0] : data) as Record<string, unknown>
  return {
    reservasCanceladas: Number(f.reservas_canceladas ?? 0),
    turnosLiberados: Number(f.turnos_liberados ?? 0),
    ofertasAnuladas: Number(f.ofertas_anuladas ?? 0),
    periodosCancelados: Number(f.periodos_cancelados ?? 0),
    deudaAnulada: Number(f.deuda_anulada ?? 0),
    periodosCobradosFuturos: Number(f.periodos_cobrados_futuros ?? 0),
  }
}

export async function reactivarCliente(studentId: string): Promise<void> {
  const { error } = await supabase.rpc('reactivar_cliente', { p_student: studentId })
  if (error?.code === 'PGRST202' || error?.code === '42883') {
    throw new Error('Para reactivar falta correr la migración 0097.')
  }
  if (error) throw errorDeLaBase(error, 'No se pudo reactivar')
}

export interface ClienteDeBaja {
  id: string
  name: string
  phone: string
  dni: string
  /** null en las bajas de antes de la 0097, que se hicieron por SQL */
  bajaAt: string | null
  bajaMotivo: string | null
}

/**
 * Las fichas inactivas, para la lista "De baja" de Clientes. Se piden
 * aparte y sólo al abrir esa lista: `fetchStudioData` trae únicamente las
 * activas, que es justamente lo que la baja aprovecha para sacarlas de
 * todos lados.
 */
export async function fetchClientesDeBaja(): Promise<ClienteDeBaja[]> {
  const { data, error } = await supabase.from('students').select('*').eq('active', false).order('name')
  if (error) throw errorDeLaBase(error, 'No se pudo traer la lista')
  return (data ?? [])
    .map((s) => ({
      id: s.id,
      name: s.name,
      phone: s.phone ?? '',
      dni: s.dni ?? '',
      // `select('*')`: antes de la 0097 estas columnas no vienen.
      bajaAt: s.baja_at ?? null,
      bajaMotivo: s.baja_motivo ?? null,
    }))
    .sort((a, b) => (b.bajaAt ?? '').localeCompare(a.bajaAt ?? '') || a.name.localeCompare(b.name))
}

/**
 * Si la ficha de quien entra al portal está dada de baja. Hace falta
 * porque el portal sólo recibe fichas activas y, sin esto, a una clienta
 * de baja le decía "tu cuenta no está vinculada", que es falso.
 */
export async function miFichaEstaDeBaja(userId: string): Promise<boolean> {
  const { data } = await supabase
    .from('students')
    .select('id')
    .eq('user_id', userId)
    .eq('active', false)
    .limit(1)
  return (data ?? []).length > 0
}

export interface NewPaymentInput {
  studentId: string
  membershipId?: string
  concept: string
  amount: number
  /**
   * El `code` del catálogo (`payment_methods`), no una de tres palabras.
   * Hasta la 0074 la base tenía su propio CHECK con cuatro valores, y esta
   * unión era su copia: agregar un medio desde Configuración obligaba a
   * tocar el código. Quien manda ahora es el catálogo.
   */
  method: string
  /**
   * De cuánto partió, antes del ajuste del medio. `amount` es lo que entró
   * a la caja. Se guardan las dos cosas por lo mismo que en `cobrar_cuota`
   * (0079): sin el precio de lista, el −5% del efectivo no se puede
   * reconstruir después.
   */
  precioLista?: number
}

/**
 * Registra un cobro suelto ("Otro cobro"); devuelve el número de
 * comprobante asignado.
 *
 * Se marca `origen = 'suelto'` (0083): no salda ninguna cuota, así que
 * anularlo no tiene deuda que reabrir. Sin la marca, la base no tenía
 * cómo distinguirlo de una cuota cobrada, y anular una remera dejaba una
 * deuda de "Remera" con mail de cobranza.
 */
export async function registerPayment(input: NewPaymentInput): Promise<number> {
  const fila = {
    student_id: input.studentId,
    membership_id: input.membershipId || null,
    concept: input.concept,
    amount: input.amount,
    due_date: hoyISO(),
    // El día lo deriva la base del instante, en el huso del estudio
    // (migración 0016). Una sola definición de "día" para todos.
    paid_at: new Date().toISOString(),
    status: 'pagado',
    method: input.method,
  }
  // Mismo criterio que `cobrar_cuota` (0079): positivo descuenta,
  // negativo es el recargo del medio.
  const conLista =
    input.precioLista !== undefined
      ? { ...fila, precio_lista: input.precioLista, descuento: input.precioLista - input.amount }
      : fila
  // De la más completa a la de siempre. PGRST204 = alguna columna no
  // existe todavía: primero `origen` (0083), después el precio de lista
  // (0079). El cobro entra igual, como entraba antes; y el que entra sin
  // la marca la recupera cuando corra la 0083, que deduce los sueltos.
  const intentos = [{ ...conLista, origen: 'suelto' }, conLista, fila]
  let data: { receipt_number: number } | null = null
  let error: { code?: string } | null = null
  for (const intento of new Set(intentos)) {
    ;({ data, error } = await supabase.from('payments').insert(intento).select().single())
    if (error?.code !== 'PGRST204') break
  }
  if (error) throw error
  return data!.receipt_number
}

/**
 * Anula un cobro. No se borra ni se toca el comprobante: el número emitido
 * queda, el pago pasa a 'anulado' y deja de contar como plata entrada.
 *
 * Si el cobro era de un día que ya se arqueó, ese arqueo NO cambia — dice
 * lo que se contó ese día y sigue siendo cierto. Lo que haya que devolver
 * se registra hoy, como movimiento de caja.
 *
 * Ojo: esto NO reabre la deuda. Es el camino de antes de la 0083 y queda
 * sólo como respaldo de `anularCobro` y `anularCuota`, que son los que usa
 * la pantalla.
 */
export async function voidPayment(paymentId: string, motivo: string): Promise<void> {
  const { data: actual } = await supabase
    .from('payments')
    .select('notes')
    .eq('id', paymentId)
    .single()
  const previo = (actual?.notes ?? '').trim()
  const { error } = await supabase
    .from('payments')
    .update({
      status: 'anulado',
      notes: [previo, `Anulado: ${motivo.trim()}`].filter(Boolean).join(' · '),
    })
    .eq('id', paymentId)
  if (error) throw error
}

/**
 * Qué queda después de anular un cobro (0083). Lo decide quien anula, y
 * la base puede no hacerlo si no corresponde:
 *
 *   · 'debe'       → la cuota vuelve a quedar pendiente.
 *   · 'nada'       → se tacha y no queda nada pendiente.
 *   · 'renovacion' → se borra el período que creó el cobro de una oferta
 *                    y la clienta vuelve a tener la oferta.
 */
export type QuedaAlAnular = 'debe' | 'nada' | 'renovacion'

export interface ResultadoDeAnular {
  comprobante: number | null
  /** Lo que se había cobrado y deja de contar como plata entrada. */
  anulado: number
  /** Lo que quedó de verdad, que puede no ser lo que se pidió. */
  queda: QuedaAlAnular
  /** La cuota pendiente que quedó en su lugar, o la oferta que se devolvió. */
  cuotaNueva: string | null
  debe: number | null
  vence: string | null
  /** La promo que conserva la cuota reabierta. */
  promo: string | null
  /** El período que se borró al deshacer la renovación. */
  periodoDesde: string | null
  periodoHasta: string | null
  /**
   * Por qué no se hizo lo que se pidió —el período sigue pago con otra
   * cuota, ya tenía una pendiente, es un cobro suelto…— o lo que conviene
   * saber, como que la oferta ya había vencido.
   */
  aviso: string | null
}

/**
 * Anula un cobro y deja lo que se pida en su lugar (0083).
 *
 * Anular sólo tachaba el cobro: la cuota no volvía a abrirse, la
 * membresía quedaba sin deuda en todas las pantallas y el proceso diario
 * no la reclamaba nunca. Lo del medio equivocado —anular para volver a
 * cobrar bien— dejaba el mes cobrado sin plata adentro.
 *
 * La base decide cuándo no corresponde lo que se pidió, y por eso lo que
 * vuelve es lo que hizo: la pantalla muestra eso en vez de dar por hecho.
 *
 * Sin la 0083 sólo se puede lo de antes, tachar, y se hace con
 * `voidPayment`: el mostrador no puede quedarse sin anular por una
 * migración. Lo otro no se hace a medias: si se pidió que vuelva a deber
 * y la base no sabe, anular igual sería el mismo agujero de siempre.
 */
export async function anularCobro(
  paymentId: string,
  motivo: string,
  queda: QuedaAlAnular,
  /** Lo que se cobró, para poder contestar igual si hay que caer a `voidPayment`. */
  cobrado: number,
  receiptNumber?: number | null
): Promise<ResultadoDeAnular> {
  const { data, error } = await supabase.rpc('anular_cobro', {
    p_payment: paymentId,
    p_motivo: motivo.trim(),
    p_queda: queda,
  })
  if (error?.code === '42883' || error?.code === 'PGRST202') {
    if (queda === 'debe') {
      throw new Error(
        'Para que vuelva a quedar debiendo falta correr la migración 0083. Mientras tanto: anulalo con "No queda debiendo" y, si la clienta está pagando ahora, cobrale bien desde "Otro cobro".'
      )
    }
    if (queda === 'renovacion') {
      throw new Error('Para deshacer la renovación falta correr la migración 0083.')
    }
    await voidPayment(paymentId, motivo)
    return {
      comprobante: receiptNumber ?? null,
      anulado: cobrado,
      queda: 'nada',
      cuotaNueva: null,
      debe: null,
      vence: null,
      promo: null,
      periodoDesde: null,
      periodoHasta: null,
      aviso: null,
    }
  }
  if (error) throw errorDeLaBase(error, 'No se pudo anular el cobro')
  const f = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | undefined
  const texto = (v: unknown) => (v == null ? null : String(v))
  return {
    comprobante: f?.comprobante == null ? null : Number(f.comprobante),
    anulado: Number(f?.anulado ?? cobrado),
    queda: (f?.queda as QuedaAlAnular) ?? 'nada',
    cuotaNueva: texto(f?.cuota_nueva),
    debe: f?.debe == null ? null : Number(f.debe),
    vence: texto(f?.vence),
    promo: texto(f?.promo),
    periodoDesde: texto(f?.periodo_desde),
    periodoHasta: texto(f?.periodo_hasta),
    aviso: texto(f?.aviso),
  }
}

/**
 * Anula una cuota que nunca se cobró (0083): la reabierta que no
 * correspondía, o la que el estudio decide no cobrar. Hasta la 0083 la
 * única salida era cancelar el período entero, que le saca las clases.
 *
 * No anula ofertas de renovación: no son deuda y caducan solas.
 *
 * Sin la 0083 cae al mismo update de `voidPayment`, que la base deja
 * pasar con `pagos.anular` (0013). La pantalla no ofrece anular ofertas,
 * que es lo único que la función frenaría y el update no.
 */
export async function anularCuota(paymentId: string, motivo: string): Promise<void> {
  const { error } = await supabase.rpc('anular_cuota', {
    p_payment: paymentId,
    p_motivo: motivo.trim(),
  })
  if (error?.code === '42883' || error?.code === 'PGRST202') {
    await voidPayment(paymentId, motivo)
    return
  }
  if (error) throw errorDeLaBase(error, 'No se pudo anular la cuota')
}

/** Cobra un pago pendiente existente; devuelve el número de comprobante. */
/**
 * Cobra el pago. `amount` viaja porque el monto puede haber cambiado al
 * elegir el medio: lo que se guarda es lo que entró de verdad a la caja,
 * no el precio de lista. Sin monto, se cobra lo que ya estaba.
 */
export async function collectPayment(
  paymentId: string,
  /** El `code` del catálogo; lo valida la base contra `payment_methods`. */
  method: string,
  amount?: number
): Promise<number> {
  const cambios: Record<string, unknown> = {
    status: 'pagado',
    method,
    paid_at: new Date().toISOString(),
  }
  if (amount !== undefined) cambios.amount = amount

  const { data, error } = await supabase
    .from('payments')
    .update(cambios)
    .eq('id', paymentId)
    .select()
    .single()
  if (error) throw error
  return data.receipt_number
}

export interface PlanInput {
  name: string
  price: number
  classCount: number
  /** Veces por semana. 0 = no aplica, como el pase de un día. */
  weeklyFrequency: number
  durationDays: number
  /** Meses de calendario (0036). 0 = manda durationDays. */
  durationMonths: number
  disciplines: Discipline[]
  description: string
  color: string
  isTrial: boolean
  /** El que la web destaca como "el más elegido" */
  popular: boolean
}

function planRow(input: PlanInput) {
  return {
    name: input.name,
    price: input.price,
    class_count: input.classCount,
    weekly_frequency: input.weeklyFrequency,
    duration_days: input.durationDays,
    duration_months: input.durationMonths,
    disciplines: input.disciplines,
    description: input.description,
    color: input.color,
    is_trial: input.isTrial,
    popular: input.popular,
  }
}

/**
 * La columna que la base dice no conocer, si el error la nombró.
 *
 * PostgREST la escribe entre comillas simples ("Could not find the
 * 'duration_months' column of 'plans' in the schema cache") y Postgres entre
 * dobles ("column \"duration_months\" of relation \"plans\" does not
 * exist"), así que se aceptan las dos.
 */
function columnaDesconocida(mensaje: string): string | null {
  const enCache = /could not find the ['"]([^'"]+)['"] column/i.exec(mensaje)
  if (enCache) return enCache[1]
  const enTabla = /column ['"]([^'"]+)['"].*does not exist/i.exec(mensaje)
  return enTabla?.[1] ?? null
}

/**
 * Escribe el plan tolerando que una migración de columna no haya corrido:
 * si la base dice que no conoce una columna, se reintenta sin ella.
 *
 * Antes miraba solo el nombre weekly_frequency (0025), y con duration_months
 * (0036) en el row eso ya no alcanzaba: el mensaje no matcheaba, el error
 * subía y guardar un plan fallaba en la pantalla. Se parsea el nombre que
 * trae el mensaje en vez de mantener una lista, que hay que ampliar en cada
 * migración y falla justo el día que alguien se olvida.
 *
 * Devuelve cuántas filas tocó: un update que la RLS no deja pasar no da
 * error, vuelve con cero filas (ver `updatePlan`).
 */
async function escribirPlan(
  escribir: (
    row: Record<string, unknown>
  ) => PromiseLike<{ data: unknown[] | null; error: { message: string } | null }>,
  row: Record<string, unknown>
): Promise<number> {
  const fila = { ...row }
  // Termina siempre: solo reintenta cuando saca una columna que el row
  // tenía, así que cada vuelta lo deja más chico. Y cualquier otro error
  // —un CHECK, un permiso, la conexión— sube con su mensaje, como antes;
  // el de la RLS, dicho en castellano.
  for (;;) {
    const { data, error } = await escribir(fila)
    if (!error) return data?.length ?? 0
    const columna = columnaDesconocida(error.message)
    if (!columna || !(columna in fila)) throw errorDeLaBase(error, 'No se pudo guardar el plan')
    delete fila[columna]
  }
}

export async function createPlan(input: PlanInput): Promise<void> {
  await escribirPlan((row) => supabase.from('plans').insert(row).select('id'), planRow(input))
}

// Desde la 0087 recepción no modifica ni da de baja planes. La pantalla ya
// no le ofrece los botones, pero una pestaña abierta desde antes de la
// migración todavía los tiene: sin mirar las filas, guardar cerraba el
// formulario como si hubiera andado y el precio seguía siendo el viejo.
export async function updatePlan(id: string, input: PlanInput): Promise<void> {
  const filas = await escribirPlan(
    (row) => supabase.from('plans').update(row).eq('id', id).select('id'),
    planRow(input)
  )
  if (filas === 0) throw new Error('Tu rol no tiene permiso para modificar planes.')
}

export async function deactivatePlan(id: string): Promise<void> {
  const { data, error } = await supabase
    .from('plans')
    .update({ active: false })
    .eq('id', id)
    .select('id')
  if (error) throw errorDeLaBase(error, 'No se pudo dar de baja el plan')
  if (!data || data.length === 0) throw new Error('Tu rol no tiene permiso para dar de baja planes.')
}

/**
 * Las clases que perdió y puede reponer en la fecha pedida (0046).
 *
 * Espeja `recupero_elegible`: se recupera lo que consumió y no usó —
 * canceló fuera de plazo, o faltó sin avisar cuando la ausencia
 * consume—, una sola vez, y dentro del mismo período que la pagó.
 *
 * Lo único que la pantalla no puede comprobar es si el estudio suspendió
 * ese día: las excepciones por fecha no viajan en la reserva. Esa la
 * descarta la base, que es la que manda; acá sobraría un candidato que
 * el mostrador va a ver rechazado con su motivo.
 */
export function clasesRecuperables(
  reservations: Reservation[],
  memberships: Membership[],
  studentId: string,
  date: string,
  settings: Settings,
  settingsMeta: StudioSetting[]
): Reservation[] {
  // Mientras el tope no rija, la base rechaza el recupero con su motivo
  // (`recupero_rige`, 0046). Ofrecerlo igual sería mostrar un camino que
  // termina en un error: la pantalla esconde lo que la base va a
  // rechazar, que es la misma regla de los permisos en sombra.
  const tope = settingsMeta.find((s) => s.key === 'recovery_max')
  if (!tope?.rige) return []

  const laAusenciaConsume = settingBool(settings, 'absence_consumes_class', true)
  // Un recupero cancelado por una suspensión (un feriado: cancel_kind
  // nulo) no cuenta como usado, igual que en `recupero_elegible` (0094).
  const yaRepuestas = new Set(
    reservations
      .filter((r) => !(r.status === 'cancelada' && !r.cancelKind))
      .map((r) => r.recoversReservationId)
      .filter(Boolean) as string[]
  )
  const periodo = new Map(memberships.map((m) => [m.id, m]))

  return reservations
    .filter((r) => {
      if (r.studentId !== studentId) return false
      // `membership_id is not null` de `recupero_elegible`: una clase que
      // nadie pagó —una excepción autorizada— no se repone.
      if (!r.membershipId) return false
      if (r.recoversReservationId) return false // un recupero no se recupera
      if (yaRepuestas.has(r.id)) return false

      // LA PREGUNTA ES POR EL PERÍODO DE LA CLASE PERDIDA, NO POR EL DE HOY.
      //
      // Así lo dice la 0046 al insertar: toma `v_rec.membership_id` —el
      // período que PAGÓ la clase perdida— y exige que la fecha del
      // recupero caiga entre su inicio y su fin. Las clases no se
      // acumulan de un mes al otro, así que reponerla fuera de su
      // membresía sería revivir una clase vencida.
      //
      // Acá se resolvía al revés: se buscaba el período que cubre la
      // fecha y se ofrecían sólo las clases de ESE período. Daba lo mismo
      // mientras hubiera un solo período por fecha, y fallaba en dos
      // casos que sí pasan:
      //
      //   · El período estaba por vencer. El filtro pedía
      //     `status === 'activa'` sobre el estado DERIVADO, y en los
      //     últimos cinco días ese estado es 'por vencer'. O sea que el
      //     recupero no se ofrecía justo en la última semana del plan
      //     —cuando más se lo necesita—, sin ningún error: el botón
      //     simplemente no estaba. 'activa' ahí era un error de
      //     categoría: en la base es la columna guardada, que sólo puede
      //     ser 'activa', 'suspendida' o 'cancelada'.
      //
      //   · Dos períodos cubrían la misma fecha. Con un pase de prueba y
      //     una mensualidad conviviendo, se elegía uno y las clases
      //     perdidas del otro desaparecían de la lista, aunque la base
      //     las hubiera aceptado.
      const m = periodo.get(r.membershipId)
      if (!m) return false
      if (date < m.startDate || date > m.endDate) return false

      return (
        (r.status === 'cancelada' && r.cancelKind === 'fuera de plazo') ||
        (r.status === 'ausente' && laAusenciaConsume)
      )
    })
    .sort((a, b) => b.date.localeCompare(a.date))
}

// ---------------------------------------------------------------
// La bitácora del cliente (0050)
//
// No viaja en `fetchStudioData`: se lee al abrir la ficha. Es historia
// que crece sin techo y que solo mira quien está parado en esa ficha —
// traerla entera en cada ingreso es el error que la 0021 vino a corregir
// para los reportes.
// ---------------------------------------------------------------

export async function fetchStudentNotes(studentId: string): Promise<StudentNote[]> {
  const { data, error } = await supabase
    .from('student_notes')
    .select('*, profiles:author_id(full_name)')
    .eq('student_id', studentId)
    .order('created_at', { ascending: false })

  // Sin la 0050 no hay bitácora, y la ficha tiene que abrir igual.
  if (error?.code === '42P01' || error?.code === 'PGRST205') return []
  if (error) throw errorDeLaBase(error, 'No se pudo leer la bitácora')

  return (data ?? []).map((n) => ({
    id: n.id,
    studentId: n.student_id,
    kind: n.kind,
    body: n.body,
    // Un autor sin perfil es una cuenta dada de baja: se dice, no se
    // inventa un nombre ni se deja el renglón vacío.
    authorName: (n.profiles as { full_name: string } | null)?.full_name ?? 'Cuenta dada de baja',
    createdAt: n.created_at,
  }))
}

export async function addStudentNote(
  studentId: string,
  body: string,
  kind: StudentNote['kind'] = 'profesora'
): Promise<void> {
  const texto = body.trim()
  if (!texto) throw new Error('Escribí la nota antes de guardarla')

  // `author_id` no se manda: lo sella la base. Mandarlo desde acá sería
  // dejar elegir quién firma, que es lo contrario de una bitácora.
  const { error } = await supabase
    .from('student_notes')
    .insert({ student_id: studentId, body: texto, kind })

  if (error?.code === '42P01' || error?.code === 'PGRST205') {
    throw new Error('Para usar la bitácora falta correr la migración 0050.')
  }
  if (error) throw errorDeLaBase(error, 'No se pudo guardar la nota')
}

export async function deleteStudentNote(id: string): Promise<void> {
  // Un delete que la política rechaza devuelve `error: null` y no borra
  // nada, así que se cuenta lo que volvió en vez de confiar en el error.
  const { data, error } = await supabase
    .from('student_notes')
    .delete()
    .eq('id', id)
    .select('id')
  if (error) throw errorDeLaBase(error, 'No se pudo borrar la nota')
  if (!data || data.length === 0) {
    throw new Error('No tenés permiso para borrar notas de la bitácora.')
  }
}

// ---------------------------------------------------------------
// Promociones (0079)
//
// El monto final NO se calcula acá: lo resuelve `cobrar_cuota()` en la
// base. Estas funciones son el catálogo —crear, editar, encender— y la
// consulta de qué promo le sirve a una cuota, que es la misma que usa la
// base para validar. Una sola definición de "aplica".
// ---------------------------------------------------------------

export interface PromocionInput {
  nombre: string
  tipo: 'porcentaje' | 'monto'
  valor: number
  ventana: 'siempre' | 'fechas' | 'dias_mes'
  desde?: string | null
  hasta?: string | null
  diaDesde?: number | null
  diaHasta?: number | null
  /** Vacío = automática: se aplica sola a quien cumpla. */
  codigo?: string | null
  usosMax?: number | null
  usosPorCliente?: number | null
  /** Vacío = todos los planes. */
  planes?: string[]
  /** Vacío = cualquier clase (0098). Con clases, exige código. */
  clases?: string[]
  /** Vacío = cualquier medio de pago (0098). */
  medios?: string[]
}

function sinPromociones(error: { code?: string } | null): boolean {
  return error?.code === '42P01' || error?.code === 'PGRST205'
}

function filaDePromo(input: PromocionInput) {
  return {
    nombre: input.nombre.trim(),
    tipo: input.tipo,
    valor: input.valor,
    ventana: input.ventana,
    // Las columnas de la ventana que no corresponden van en nulo, no con
    // el valor viejo: el CHECK de la 0079 exige que la forma elegida
    // tenga sus datos, y dejar los de la otra confunde al que después lee
    // la fila.
    desde: input.ventana === 'fechas' ? input.desde || null : null,
    hasta: input.ventana === 'fechas' ? input.hasta || null : null,
    dia_desde: input.ventana === 'dias_mes' ? input.diaDesde ?? null : null,
    dia_hasta: input.ventana === 'dias_mes' ? input.diaHasta ?? null : null,
    // El único texto único que tipea una persona en este sistema. Se
    // normaliza como el `code` de los medios de pago: sin tildes, sin
    // espacios, en mayúsculas — que es como se lee un cupón en un cartel.
    codigo: input.codigo?.trim()
      ? input.codigo
          .trim()
          .toUpperCase()
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .replace(/[^A-Z0-9]+/g, '')
      : null,
    usos_max: input.usosMax ?? null,
    usos_por_cliente: input.usosPorCliente ?? null,
    planes: input.planes ?? [],
    clases: input.clases ?? [],
    medios: input.medios ?? [],
  }
}

/**
 * Guarda una promo aunque la 0098 todavía no haya corrido.
 *
 * Sin la 0098 no existen `clases` ni `medios`, y PostgREST rechaza la
 * fila entera por una columna que no conoce (PGRST204). Si la promo no
 * usa ninguna de las dos, se vuelve a mandar sin ellas y se guarda como
 * siempre. Si las usa, se dice qué falta: guardarla sin esas condiciones
 * sería cargar una promo que descuenta sin los límites que el estudio le
 * puso.
 */
async function escribirPromo(
  input: PromocionInput,
  escribir: (fila: Record<string, unknown>) => Promise<{ error: { code?: string; message?: string } | null; id?: string }>
): Promise<string | undefined> {
  const fila: Record<string, unknown> = filaDePromo(input)
  let r = await escribir(fila)
  if (r.error?.code === 'PGRST204' && /clases|medios/.test(r.error.message ?? '')) {
    if ((input.clases?.length ?? 0) > 0 || (input.medios?.length ?? 0) > 0) {
      throw new Error('Para limitar la promo a algunas clases o medios de pago falta correr la migración 0098.')
    }
    delete fila.clases
    delete fila.medios
    r = await escribir(fila)
  }
  if (sinPromociones(r.error)) {
    throw new Error('Para usar promociones falta correr la migración 0079.')
  }
  if (r.error?.code === '23505') throw new Error('Ya existe una promoción con ese código.')
  if (r.error?.code === '23514' && /promociones_clases_con_codigo/.test(r.error.message ?? '')) {
    throw new Error('Una promo que limita las clases necesita código: la clienta tiene que elegirla.')
  }
  if (r.error) throw errorDeLaBase(r.error, 'No se pudo guardar la promoción')
  return r.id
}

export async function fetchPromociones(): Promise<Promocion[]> {
  const { data, error } = await supabase
    .from('promociones')
    .select('*')
    .order('sort_order')
    .order('created_at', { ascending: false })
  if (sinPromociones(error)) return []
  if (error) throw error
  return (data ?? []).map((p) => ({
    id: p.id,
    nombre: p.nombre,
    tipo: p.tipo,
    valor: Number(p.valor),
    ventana: p.ventana,
    desde: p.desde ?? null,
    hasta: p.hasta ?? null,
    diaDesde: p.dia_desde ?? null,
    diaHasta: p.dia_hasta ?? null,
    codigo: p.codigo ?? null,
    usosMax: p.usos_max ?? null,
    usosPorCliente: p.usos_por_cliente ?? null,
    planes: p.planes ?? [],
    // Sin la 0098 las columnas no vienen: vacío es "sin límite", que es
    // lo que rige mientras tanto.
    clases: p.clases ?? [],
    medios: p.medios ?? [],
    active: p.active,
    rige: p.rige,
  }))
}

export async function createPromocion(input: PromocionInput): Promise<string> {
  const id = await escribirPromo(input, async (fila) => {
    const { data, error } = await supabase.from('promociones').insert(fila).select('id').single()
    return { error, id: data?.id as string | undefined }
  })
  return id as string
}

export async function updatePromocion(id: string, input: PromocionInput): Promise<void> {
  await escribirPromo(input, async (fila) => {
    const { error } = await supabase.from('promociones').update(fila).eq('id', id)
    return { error }
  })
}

/** Encenderla es lo que la hace descontar. Nace apagada a propósito. */
export async function setPromocionRige(id: string, rige: boolean): Promise<void> {
  const { error } = await supabase.from('promociones').update({ rige }).eq('id', id)
  if (error) throw errorDeLaBase(error, 'No se pudo cambiar el estado')
}

/** No se borra: una promoción con cobros hechos los sigue explicando. */
export async function deactivatePromocion(id: string): Promise<void> {
  const { error } = await supabase
    .from('promociones')
    .update({ active: false, rige: false })
    .eq('id', id)
  if (error) throw errorDeLaBase(error, 'No se pudo dar de baja la promoción')
}

export interface PromoAplicable {
  id: string
  nombre: string
  tipo: 'porcentaje' | 'monto'
  valor: number
  codigo: string | null
  usosRestantes: number | null
  /** Vacío = cualquier medio (0098). */
  medios: string[]
  /** Vacío = cualquier clase. Con clases, ata el plan a ellas (0098). */
  clases: string[]
}

/** Qué promociones le sirven HOY a esa cuota. La misma que valida la base. */
export async function promocionesPara(paymentId: string): Promise<PromoAplicable[]> {
  const { data, error } = await supabase.rpc('promociones_para', { p_payment: paymentId })
  if (error) {
    if (error.code === 'PGRST202') return []
    throw errorDeLaBase(error, 'No se pudieron leer las promociones')
  }
  return (data ?? []).map((p: Record<string, unknown>) => ({
    id: p.id as string,
    nombre: p.nombre as string,
    tipo: p.tipo as 'porcentaje' | 'monto',
    valor: Number(p.valor),
    codigo: (p.codigo as string) ?? null,
    usosRestantes: p.usos_restantes === null ? null : Number(p.usos_restantes),
    // Sin la 0098 la función no las devuelve.
    medios: (p.medios as string[] | null) ?? [],
    clases: (p.clases as string[] | null) ?? [],
  }))
}

/** El período de la clienta que una promo ata a ciertas clases (0098). */
export interface PromoConHorario {
  membershipId: string
  promocion: string
  clases: string[]
}

/**
 * Para el portal: qué períodos suyos quedaron atados a los horarios de
 * una promo, y a cuáles (`mis_promos_con_horario`, 0098). Así no le
 * ofrece reservar lo que la base le va a rechazar.
 *
 * Sin la 0098 —o si la base no contesta— devuelve una lista vacía: el
 * portal ofrece todo, como antes, y la base decide.
 */
export async function misPromosConHorario(): Promise<PromoConHorario[]> {
  try {
    const { data, error } = await supabase.rpc('mis_promos_con_horario')
    if (error) return []
    return ((data ?? []) as Array<Record<string, unknown>>).map((r) => ({
      membershipId: r.membership_id as string,
      promocion: r.promocion as string,
      clases: (r.clases as string[] | null) ?? [],
    }))
  } catch {
    return []
  }
}

/**
 * Con qué regla cobra la base una cuota con promo: si el recargo del
 * medio va encima de la promo (0086) o si la promo lo reemplaza (0079).
 *
 * La pantalla anticipa el monto antes de cobrar, y con tarjeta las dos
 * reglas dan números distintos ($78.750 contra $63.000 en una cuota de
 * $70.000 con 10%). Anticipar la nueva antes de que corra la 0086 sería
 * prometer un número que la base no cobra.
 *
 * Se le pregunta a `regla_del_cobro()` (0086), que lo deduce del cuerpo
 * de `cobrar_cuota` —lo único que cambia, y que desde acá no se ve—. No
 * alcanza con que exista `precio_de_cobro`: si alguien vuelve
 * `cobrar_cuota` a la de la 0079 y la función pura queda, la pantalla
 * prometería la regla nueva y la base cobraría la vieja. Sin la función
 * (PGRST202, o 42883 si la pregunta llega a Postgres), la 0086 no corrió:
 * la regla es la de la 0079. Es el mismo patrón que `miTopeDeFijos` con
 * la 0082.
 *
 * Devuelve `null` cuando no se pudo saber (sin red, un error de la base,
 * una regla que esta pantalla no conoce). No se adivina: la pantalla lo
 * dice en vez de mostrar un número que puede no ser.
 */
export async function reglaDelCobro(): Promise<ReglaDelCobro | null> {
  try {
    const { data, error } = await supabase.rpc('regla_del_cobro')
    if (error) {
      return error.code === 'PGRST202' || error.code === '42883' ? 'reemplaza' : null
    }
    return data === 'respeta_recargo' || data === 'reemplaza' ? data : null
  } catch {
    return null
  }
}

/**
 * Si el cobro de esa cuota se hizo con el cupón que se escribió.
 *
 * `cobrar_cuota` devuelve el nombre de la promo, no cuál era: desde la
 * 0086, un cupón que no le gana al descuento del medio no se aplica y en
 * su lugar puede entrar la automática, así que "hubo promo" no quiere
 * decir "se usó el cupón". Se mira la promo que quedó en el cobro.
 *
 * `null` si no se pudo leer: quien pregunta no dice nada en vez de
 * afirmar algo que no sabe.
 */
export async function cuponUsadoEnElCobro(paymentId: string, codigo: string): Promise<boolean | null> {
  try {
    const { data: pago, error } = await supabase
      .from('payments')
      .select('promocion_id')
      .eq('id', paymentId)
      .maybeSingle()
    if (error || !pago) return null
    if (!pago.promocion_id) return false
    const { data: promo, error: errPromo } = await supabase
      .from('promociones')
      .select('codigo')
      .eq('id', pago.promocion_id)
      .maybeSingle()
    if (errPromo || !promo) return null
    return (promo.codigo ?? '').toUpperCase() === codigo.trim().toUpperCase()
  } catch {
    return null
  }
}

/**
 * Cobrar una cuota. La cuenta la hace la base (0079, 0086).
 *
 * Reemplaza al update directo que hacía el navegador: con promociones y
 * topes de uso, un monto calculado en el cliente no se puede hacer
 * cumplir. Devuelve lo que efectivamente se aplicó, que es lo que la
 * pantalla muestra después.
 */
export async function cobrarCuota(
  paymentId: string,
  method: string,
  codigo?: string | null
): Promise<{ comprobante: number; cobrado: number; lista: number; promo: string | null }> {
  const { data, error } = await supabase.rpc('cobrar_cuota', {
    p_payment: paymentId,
    p_method: method,
    p_codigo: codigo?.trim() ? codigo.trim() : null,
  })
  if (error) {
    if (error.code === 'PGRST202') {
      throw new Error('Para cobrar con promociones falta correr la migración 0079.')
    }
    throw errorDeLaBase(error, 'No se pudo cobrar')
  }
  const fila = Array.isArray(data) ? data[0] : data
  return {
    comprobante: Number(fila.comprobante),
    cobrado: Number(fila.cobrado),
    lista: Number(fila.lista),
    promo: (fila.promo as string) ?? null,
  }
}

/** Lo que deja `anotar_clase_suelta` (0099). */
export interface ClaseSuelta {
  clienteId: string
  /** El cobro, listo para abrirlo en "Cobrar". */
  cobroId: string
  concepto: string
  precio: number
  vence: string
  /** Había cancelado una que ya estaba paga: no hay nada que cobrar. */
  pagada: boolean
}

/**
 * Anotar a alguien sin plan en una clase, y dejarle el cobro pendiente.
 *
 * La ficha, la reserva y el cobro salen en una sola transacción de la
 * base: si la clase está completa, tampoco queda la ficha a medio hacer.
 * El precio lo pone la base; el que muestra la pantalla es la vista
 * previa del mismo parámetro.
 */
export async function anotarClaseSuelta(input: {
  classId: string
  date: string
  /** Quien ya tiene ficha. Sin esto, se crea una con nombre y teléfono. */
  studentId?: string
  nombre?: string
  telefono?: string
}): Promise<ClaseSuelta> {
  const { data, error } = await supabase.rpc('anotar_clase_suelta', {
    p_class: input.classId,
    p_date: input.date,
    p_student: input.studentId ?? null,
    p_nombre: input.nombre ?? null,
    p_telefono: input.telefono ?? null,
  })
  if (error?.code === 'PGRST202' || error?.code === '42883') {
    throw new Error('Para cobrar una clase suelta falta correr la migración 0099.')
  }
  if (error) throw errorDeLaBase(error, 'No se pudo anotar la clase suelta')
  const f = (Array.isArray(data) ? data[0] : data) as Record<string, unknown>
  return {
    clienteId: String(f.cliente),
    cobroId: String(f.cobro),
    concepto: String(f.concepto),
    precio: Number(f.precio),
    vence: String(f.vence),
    pagada: f.pagada === true,
  }
}

export interface ResultadoDelAnuncio {
  destinatarios: number
  conMail: number
  enviados: number
  enCampana: number
  aviso: string | null
  motivo: string | null
}

/**
 * Anunciar una promoción por mail a las clientas activas.
 *
 * Va por el servidor porque mandar mails necesita la clave de Resend, y
 * porque leer el padrón entero para escribirle a cada una es algo que la
 * clienta logueada no puede —ni tiene que poder— hacer desde el navegador.
 *
 * `prueba` manda uno solo, al mail de quien aprieta el botón.
 */
export async function anunciarPromocion(
  promocionId: string,
  prueba = false
): Promise<ResultadoDelAnuncio & { prueba?: boolean }> {
  const { data: { session } } = await supabase.auth.getSession()
  if (!session) throw new Error('Sesión expirada, volvé a ingresar')

  const res = await fetch('/api/admin/promos/anunciar', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${session.access_token}`,
    },
    body: JSON.stringify({ promocionId, prueba }),
  })
  const json = await res.json().catch(() => null)
  if (!res.ok) throw new Error(json?.error ?? `Error del servidor (${res.status})`)
  return json
}

// ---------------------------------------------------------------
// Turnos fijos (0048)
//
// Un turno fijo es el derecho de un cliente sobre un día y hora de la
// grilla, no una reserva ni un conjunto de reservas. Por eso asignarlo,
// liberarlo o pausarlo escribe una fila de `fixed_slots` y nada más.
//
// Lo que sí toca `reservations` es completar sus fechas
// (`reservarFechasDelTurno`), y eso va aparte y de a una, por el mismo
// insert que la reserva a mano. El cupo de cada fecha lo ocupan esas
// reservas, no el turno: `enforce_class_capacity` no mira `fixed_slots`.
// ---------------------------------------------------------------

/** El aviso de que la 0048 todavía no corrió, dicho una sola vez. */
function sinTurnosFijos(error: { code?: string } | null): boolean {
  // 42P01 = la tabla no existe. PGRST205 = PostgREST no la conoce todavía.
  return error?.code === '42P01' || error?.code === 'PGRST205'
}

/**
 * Las fechas de esa clase, semana a semana, entre dos días inclusive.
 *
 * Es sólo el calendario: no sabe qué tiene reservado nadie. Lo que un
 * turno fijo todavía puede llenar lo dice `fechasPorCompletar`, que
 * arranca de acá. El día de la semana sale de la clase y no de una fecha
 * reservada, porque es el mismo dato con el que la base valida
 * (`reserva_en_hora`).
 */
export function fechasDelTurno(diaDeLaSemana: number, desde: string, hasta: string): string[] {
  const fechas: string[] = []
  // `mondayOf` usa la misma convención que `class_sessions.day_of_week`:
  // 0 es lunes. Mezclarlas corre la grilla un día entero.
  let f = addDays(mondayOf(desde), diaDeLaSemana)
  // Si esa semana ya pasó, se arranca en la siguiente.
  if (f < desde) f = addDays(f, 7)
  while (f <= hasta) {
    fechas.push(f)
    f = addDays(f, 7)
  }
  return fechas
}

/**
 * De qué período salen las fechas de un turno fijo.
 *
 * El que cubre esa fecha y, si ninguno la cubre, el próximo en arrancar.
 * Lo segundo es la tanda de la apertura: el 27/09 las clientas entran con
 * un plan que arranca el 29, y hasta acá el portal miraba "el período de
 * hoy", que para ellas no existe — así que nunca les ofrecía el fijo.
 *
 * El pase de prueba va último aunque cubra la fecha: FE FIRST dice una vez
 * por semana porque es UNA clase, no porque ella vaya a venir una vez, y el
 * período del pase son siete días. La que usó su clase gratis el sábado y
 * arranca FE FLOW el martes quiere completar el mes de FE FLOW.
 *
 * Ojo, que no es "el plan que paga la clase": ése es `membresia_para`
 * (0037), que cobra primero la que todavía tiene clases y vence antes —o
 * sea, un pase sin usar—. Acá la pregunta es otra, de qué plan son las
 * semanas que vienen, y por eso el pase va al revés. Con un pase sin usar
 * que cubra la primera fecha de un lote, esa fecha se la cobra el pase y
 * las demás este plan.
 *
 * Es el mismo orden que `plan_de_los_fijos` (0082), que es el que pone el
 * tope de horarios en la base. El tope el portal no lo calcula: se lo
 * pregunta (`miTopeDeFijos`). Pero que las fechas propuestas y el tope
 * hablen del mismo plan depende de que los dos órdenes coincidan, así
 * que si uno cambia, cambia el otro.
 *
 * Suspendida y cancelada no entran: en la base son las que no tienen
 * `status = 'activa'`, y ésas no pagan ninguna clase.
 */
export function periodoDelTurno(
  propias: Membership[],
  planes: Plan[],
  fecha: string
): Membership | undefined {
  const esPase = (m: Membership) => (planes.find((p) => p.id === m.planId)?.isTrial ? 1 : 0)
  const cubre = (m: Membership) => (m.startDate <= fecha ? 1 : 0)
  return propias
    .filter((m) => m.status !== 'cancelada' && m.status !== 'suspendida' && m.endDate >= fecha)
    .sort(
      (a, b) =>
        esPase(a) - esPase(b) ||
        cubre(b) - cubre(a) ||
        // Entre las que cubren, la que más lejos llega (0078); entre las
        // que todavía no arrancaron, la que arranca primero.
        (cubre(a) ? b.endDate.localeCompare(a.endDate) : a.startDate.localeCompare(b.startDate))
    )[0]
}

/**
 * El período de una fecha que se está MIRANDO, que no es lo mismo que el
 * de una fecha reservada.
 *
 * El mostrador abre el martes 20/10 para darle el horario a una clienta
 * cuyo plan vence el 14/10. `periodoDelTurno` con el 20/10 no encuentra
 * nada —descarta todo plan que venza antes—, y la Agenda le decía "no
 * tiene un plan vigente ni por empezar" a alguien que está yendo. Si la
 * fecha no tiene período, se mira el de hoy: la pantalla puede decir "su
 * plan no llega a esta fecha", que es lo que pasa.
 */
export function periodoMirando(
  propias: Membership[],
  planes: Plan[],
  fecha: string,
  hoy: string = hoyISO()
): Membership | undefined {
  return periodoDelTurno(propias, planes, fecha > hoy ? fecha : hoy) ?? periodoDelTurno(propias, planes, hoy)
}

/**
 * Las fechas que un turno fijo todavía puede llenar dentro de un período.
 *
 * DENTRO DEL PERÍODO. No hasta `prioridad_hasta`, que suma los días de
 * gracia y el período que tenga encolado: eso le reservaría clases que
 * paga otro plan, cuando lo que pidió es "el mes que tiene".
 *
 * DESDE DÓNDE depende de quién pregunta, y por eso es un parámetro:
 *
 *   · Al hacer fijo un horario, desde la fecha que eligió —la que acaba
 *     de reservar ella, o la que el mostrador tiene abierta—. Si reservó
 *     el 06/10 y no el 29/09, es porque el 29 no viene: anotárselo le
 *     gastaba una clase del plan y, para deshacerlo, una de sus
 *     devoluciones del período (0076). Es el "desde mañana" que tenía
 *     antes la hoja, dicho con la fecha.
 *   · Al completar un horario que ya es suyo, desde la primera fecha que
 *     ya tiene de ese horario en el período, o desde que arranca si no
 *     tiene ninguna (`turnoPorCompletar` dice por qué).
 *
 * Y nunca antes de que arranque el período ni antes de hoy.
 *
 * Sin las fechas en las que ya tiene una reserva de esa clase, en
 * cualquier estado. Ésa es la cuenta que evita descontar dos veces: la
 * clase que acaba de reservar —la que disparó la pregunta—, las que le
 * anotó el mostrador al darle el horario, las que ya se anotó ella. Una en
 * lista de espera también, porque volver a insertarla choca con la
 * restricción única y sale como un error que no le dice nada.
 *
 * Las canceladas también quedan afuera, y por dos razones. Una es de
 * ella: si canceló el 13 es porque ese día no viene, y un "completá tu
 * horario" que se la vuelve a anotar le deshace lo que decidió. La otra
 * es de la base: esa fecha no entraría por el insert sino por
 * `reactivar_reserva` (0031), que no vuelve a mirar el saldo —está
 * anotado en la §0—. Así todo lo que se completa pasa por el insert y por
 * `consumir_clase` entero.
 *
 * Las suspendidas y las que ya cerraron no se ofrecen: las va a rechazar
 * la base, y listarlas en "te anotamos en…" sería prometer una fecha que
 * no existe.
 *
 * Las que ya están completas van aparte, en `llenas`, si se sabe la
 * ocupación. Sin eso, la tarjeta de Inicio le ofrecía para siempre la
 * misma fecha llena: la reserva fallaba, no quedaba registrada, y la
 * cuenta de "te faltan" no bajaba nunca. Si la ocupación no se sabe
 * (`ocupacion` sin pasar), no se filtra nada y la base dice cuál está
 * llena al reservar.
 */
export function fechasPorCompletar({
  clase,
  periodo,
  desde,
  studentId,
  reservas,
  ocurrencias = [],
  ocupacion,
  ahora = ahoraDelEstudio(),
  minutosDeCorte = 0,
}: {
  clase: { id: string; dayOfWeek: number; time: string; capacity: number }
  periodo: { startDate: string; endDate: string }
  desde?: string
  studentId: string
  reservas: Reservation[]
  ocurrencias?: ClassOccurrence[]
  /** Anotadas por `${classId}|${fecha}`, de `fetchOcupacionDeClases`. */
  ocupacion?: Map<string, number>
  ahora?: { fecha: string; hora: string }
  minutosDeCorte?: number
}): { fechas: string[]; llenas: string[] } {
  const arranque = [periodo.startDate, desde ?? ''].reduce((a, b) => (b > a ? b : a), ahora.fecha)
  const tomadas = new Set(
    reservas.filter((r) => r.studentId === studentId && r.classId === clase.id).map((r) => r.date)
  )
  const fechas: string[] = []
  const llenas: string[] = []
  for (const f of fechasDelTurno(clase.dayOfWeek, arranque, periodo.endDate)) {
    if (tomadas.has(f)) continue
    const exc = ocurrencias.find((o) => o.classId === clase.id && o.date === f)
    if (exc?.status === 'suspendida') continue
    if (reservaCerrada(f, exc?.startTime ?? clase.time, ahora, minutosDeCorte)) continue
    // El mismo cupo que mira `enforce_class_capacity` (0018): el de ese día
    // si el estudio lo cambió, y si no el de la clase. Una fecha sin fila
    // en la vista es una fecha sin nadie anotado.
    if (ocupacion && (ocupacion.get(`${clase.id}|${f}`) ?? 0) >= (exc?.capacity ?? clase.capacity)) {
      llenas.push(f)
      continue
    }
    fechas.push(f)
  }
  return { fechas, llenas }
}

/**
 * Lo que le falta a un horario que ya es suyo: de qué período y qué fechas.
 *
 * Mira primero el período de `mirando` —hoy, en el portal; la fecha que el
 * mostrador tiene abierta, en la Agenda— y, si ahí no le entra ninguna,
 * el siguiente: el que arranca después de que ése vence. Lo segundo es la
 * renovación. Pagó el mes que viene, el período nuevo quedó encolado
 * ('futura'), y el de hoy ya tiene todas las fechas anotadas o las clases
 * agotadas. Sin mirar el siguiente, el "cuando renueves, las completás
 * desde Inicio" de la hoja recién valía el día que arrancaba, y hasta ese
 * día sus martes quedaban libres para cualquiera.
 *
 * Y dentro de cada período, desde la primera fecha de ese horario que ya
 * tiene ahí, en cualquier estado; si no tiene ninguna, desde que arranca.
 * Completar es llenar los huecos de lo que empezó, no volver para atrás:
 * a la que hizo fijo el martes desde el 06/10 —porque el 29/09 no venía—
 * la tarjeta de Inicio le ofrecía el 29 hasta que pasara, y el renglón de
 * la Agenda también. Con el mes que viene sin nada anotado, o con el
 * horario que le dio el mostrador antes de que la Agenda anotara fechas,
 * no hay primera fecha y se completa entero.
 *
 * Nulo si no tiene período. Si tiene y no le entra nada en ninguno, vuelve
 * el primero con `entran` en cero, para que la pantalla pueda decir por qué.
 */
export function turnoPorCompletar({
  propias,
  planes,
  mirando,
  ...resto
}: Omit<Parameters<typeof fechasPorCompletar>[0], 'periodo' | 'desde'> & {
  propias: Membership[]
  planes: Plan[]
  mirando: string
}): { periodo: Membership; fechas: string[]; llenas: string[]; libres: number; entran: number } | null {
  const hoy = resto.ahora?.fecha ?? hoyISO()
  const cuenta = (periodo: Membership) => {
    const primera = resto.reservas
      .filter(
        (r) =>
          r.studentId === resto.studentId &&
          r.classId === resto.clase.id &&
          r.date >= periodo.startDate &&
          r.date <= periodo.endDate
      )
      .map((r) => r.date)
      .sort()[0]
    const { fechas, llenas } = fechasPorCompletar({ ...resto, periodo, desde: primera })
    const libres = Math.max(0, periodo.classesTotal - periodo.classesUsed)
    return { periodo, fechas, llenas, libres, entran: Math.min(fechas.length, libres) }
  }
  const primero = periodoMirando(propias, planes, mirando, hoy)
  if (!primero) return null
  const deEste = cuenta(primero)
  if (deEste.entran > 0) return deEste
  const siguiente = periodoDelTurno(propias, planes, addDays(primero.endDate, 1))
  if (!siguiente || siguiente.id === primero.id) return deEste
  const delOtro = cuenta(siguiente)
  return delOtro.entran > 0 ? delOtro : deEste
}

/**
 * Cuántas hay anotadas en esas clases, fecha por fecha, entre dos días.
 * Clave `${classId}|${fecha}`.
 *
 * De `class_occupancy` y no de las reservas del paquete, por lo mismo que
 * la grilla: la clienta sólo lee las suyas, y contar sobre eso diría que
 * todo martes tiene lugar.
 *
 * `undefined` si la vista no contesta, y no un mapa vacío: vacío quiere
 * decir "no hay nadie anotado en ninguna", que es una afirmación. Sin
 * dato, `fechasPorCompletar` no filtra y la base dice cuál está llena al
 * reservar.
 */
export async function fetchOcupacionDeClases(
  classIds: string[],
  desde: string,
  hasta: string
): Promise<Map<string, number> | undefined> {
  if (classIds.length === 0 || hasta < desde) return new Map()
  try {
    const { data, error } = await supabase
      .from('class_occupancy')
      .select('class_id, date, confirmed')
      .in('class_id', classIds)
      .gte('date', desde)
      .lte('date', hasta)
    if (error) return undefined
    const map = new Map<string, number>()
    for (const row of (data ?? []) as Array<{ class_id: string; date: string; confirmed: number | string }>) {
      map.set(`${row.class_id}|${row.date}`, Number(row.confirmed))
    }
    return map
  } catch {
    return undefined
  }
}

/**
 * Cuántos horarios fijos le tocan, según la base (0082). Número, o `null`
 * si no hay tope: sin plan, o con un plan que no declara su frecuencia.
 *
 * `undefined` quiere decir "no sé", y no es lo mismo que `null`. Viene así
 * cuando la 0082 todavía no corrió —la función no existe: 42883 o
 * PGRST202— o cuando la pregunta falló. En los dos casos el portal se
 * queda con lo de antes: el tope del plan que muestra, y el fijo sólo para
 * quien tiene un plan que cubra hoy, porque sin la 0082 la base sigue
 * siendo la 0077 y la 0078, y ofrecerle otra cosa era ofrecerle algo que
 * la base rechaza siempre.
 *
 * Que exista la función es además la forma de saber que la 0082 corrió:
 * cambia el cuerpo de dos funciones que ya existían, y eso desde acá no se
 * ve.
 */
export async function miTopeDeFijos(): Promise<number | null | undefined> {
  try {
    const { data, error } = await supabase.rpc('mi_tope_de_fijos')
    if (error) return undefined
    return typeof data === 'number' && data > 0 ? data : null
  } catch {
    return undefined
  }
}

/**
 * El turno fijo que la clienta se da a sí misma (0077).
 *
 * Va por función y no escribiendo `fixed_slots`: su política de insert
 * pide `turnos.asignar`, que es del mostrador. La función valida que la
 * clase se repita, que tenga un plan vigente o por empezar (0082) y que no
 * lo tenga ya, y cada rechazo viene con el texto que ella lee.
 */
export async function tomarTurnoFijoPropio(classId: string): Promise<string> {
  const { data, error } = await supabase.rpc('turno_fijo_propio', { p_class: classId })
  if (error) {
    if (error.code === 'PGRST202') {
      throw new Error('Para elegir tu horario fijo falta correr la migración 0077.')
    }
    // El texto de la 0077, que pedía una membresía que cubriera HOY. El
    // portal no le ofrece el fijo con un plan por empezar mientras la
    // 0082 no corrió (`miTopeDeFijos`), así que esto es la red: si igual
    // llega, lo que le pasa es que su plan todavía no arrancó. Dicho así, y
    // no "necesitás una membresía", que a quien ya pagó le suena a que el
    // pago no entró. Y sin nombrar migraciones, que es cosa nuestra.
    if (/membresía vigente para tomar un horario fijo/i.test(error.message ?? '')) {
      throw new Error(
        'Tu plan todavía no arrancó: el horario fijo lo vas a poder elegir desde el día que empieza. La reserva que hiciste queda en pie.'
      )
    }
    throw errorDeLaBase(error, 'No se pudo tomar el horario fijo')
  }
  return data as string
}

export async function soltarTurnoFijoPropio(slotId: string): Promise<void> {
  const { error } = await supabase.rpc('soltar_turno_fijo_propio', { p_slot: slotId })
  if (error) {
    if (error.code === 'PGRST202') {
      throw new Error('Para dejar tu horario fijo falta correr la migración 0077.')
    }
    throw errorDeLaBase(error, 'No se pudo dejar el horario fijo')
  }
}

/**
 * Reserva las fechas del turno, una por una, y cuenta qué pasó con cada
 * una.
 *
 * De a una y no en lote a propósito: cada fecha pasa por `consumir_clase`
 * con sus reglas —membresía que cubra ESA fecha, saldo, cupo, disciplina—
 * y una que no entra no tiene por qué arrastrar a las demás. La semana
 * que está completa se saltea con su motivo, y la clienta ve qué quedó
 * reservado y qué no.
 *
 * Se corta al primer "sin clases": una vez agotado el plan, las que
 * siguen van a fallar todas por lo mismo y repetir el mismo error cuatro
 * veces no le dice nada nuevo.
 *
 * Y se corta también al llegar a `tope`, que es lo que la pantalla le
 * dijo antes de apretar: "te descuenta N clases". La base corta sola al
 * agotarse el plan cuando la fecha entra por insert, que es lo normal
 * desde que `fechasPorCompletar` deja afuera las canceladas. Si alguna
 * llegara por `reactivar_reserva` (0031) —otra pantalla, una carrera—,
 * ese camino no mira el saldo, y esto es la red de este lado.
 */
export async function reservarFechasDelTurno(
  studentId: string,
  classId: string,
  fechas: string[],
  tope: number = Infinity
): Promise<{ hechas: string[]; fallaron: Array<{ fecha: string; motivo: string }> }> {
  const hechas: string[] = []
  const fallaron: Array<{ fecha: string; motivo: string }> = []
  for (const fecha of fechas) {
    if (hechas.length >= tope) break
    try {
      await createReservation(studentId, classId, fecha, 'confirmada')
      hechas.push(fecha)
    } catch (err) {
      const motivo = err instanceof Error ? err.message : 'No se pudo reservar'
      fallaron.push({ fecha, motivo })
      if (/clases de su plan|clases del plan/i.test(motivo)) break
    }
  }
  return { hechas, fallaron }
}

export async function asignarTurnoFijo(studentId: string, classId: string): Promise<void> {
  const { error } = await supabase
    .from('fixed_slots')
    .insert({ student_id: studentId, class_id: classId })

  if (sinTurnosFijos(error)) {
    throw new Error('Para usar los turnos fijos falta correr la migración 0048.')
  }
  // El índice parcial: ya tiene un turno vivo en esa clase.
  if (error?.code === '23505') {
    throw new Error('Ese cliente ya tiene un turno fijo en esa clase.')
  }
  if (error) throw errorDeLaBase(error, 'No se pudo asignar el turno fijo')
}

/**
 * Cambiarle el horario sin perder el historial: se libera el que tenía y
 * se le da el nuevo. Dos filas y no un `update` del `class_id`, porque
 * "quién ocupaba este horario antes" es justamente lo que explica por qué
 * hoy está libre — y con un update esa respuesta se pierde.
 *
 * Si el turno nuevo no entra por cupo, el viejo ya quedó liberado. Es el
 * orden correcto igual: al revés, mover a alguien dentro de una clase
 * llena fallaría siempre contra su propio lugar.
 */
export async function moverTurnoFijo(
  slotId: string,
  studentId: string,
  nuevaClaseId: string
): Promise<void> {
  await liberarTurnoFijo(slotId, 'Cambio de horario')
  await asignarTurnoFijo(studentId, nuevaClaseId)
}

export async function liberarTurnoFijo(slotId: string, motivo: string): Promise<void> {
  const texto = motivo.trim()
  if (!texto) throw new Error('Escribí por qué se libera el turno')

  const { error } = await supabase
    .from('fixed_slots')
    .update({ estado: 'liberado', motivo: texto })
    .eq('id', slotId)

  if (sinTurnosFijos(error)) {
    throw new Error('Para usar los turnos fijos falta correr la migración 0048.')
  }
  if (error) throw errorDeLaBase(error, 'No se pudo liberar el turno')
}

/** Lo conserva sin usarlo: nadie más se lo puede tomar, pero no ocupa cupo. */
export async function pausarTurnoFijo(slotId: string, motivo: string): Promise<void> {
  const { error } = await supabase
    .from('fixed_slots')
    .update({ estado: 'pausado', motivo: motivo.trim() || null })
    .eq('id', slotId)
  if (error) throw errorDeLaBase(error, 'No se pudo pausar el turno')
}

export async function reactivarTurnoFijo(slotId: string): Promise<void> {
  const { error } = await supabase
    .from('fixed_slots')
    .update({ estado: 'activo', motivo: null })
    .eq('id', slotId)
  if (error) throw errorDeLaBase(error, 'No se pudo reactivar el turno')
}

/**
 * Mover el vencimiento de un período (0047).
 *
 * Se puede porque el trigger de la 0036 calcula la vigencia al crear el
 * período y no la vuelve a pisar. La base sella quién lo movió y cuándo,
 * y rechaza un vencimiento anterior al inicio.
 *
 * El motivo es obligatorio de este lado: la columna lo admite en nulo
 * —hay filas viejas sin él— pero un vencimiento corrido sin explicación
 * no se distingue de un error de tipeo, y la clienta lo lee en su portal.
 */
export async function moverVencimiento(
  membershipId: string,
  endDate: string,
  motivo: string
): Promise<void> {
  const texto = motivo.trim()
  if (!texto) throw new Error('Escribí por qué se mueve el vencimiento')

  const { error } = await supabase
    .from('memberships')
    .update({ end_date: endDate, end_date_motivo: texto })
    .eq('id', membershipId)

  if (error?.code === '42703') {
    throw new Error('Para mover el vencimiento falta correr la migración 0047.')
  }
  if (error) throw errorDeLaBase(error, 'No se pudo mover el vencimiento')
}

/**
 * El error de la base, convertido en uno que la pantalla sepa leer.
 *
 * Supabase devuelve un objeto plano —`{ message, code, details, hint }`—
 * y no una instancia de `Error`. Las pantallas lo reciben con
 * `err instanceof Error ? err.message : 'No se pudo…'`, así que la rama
 * que corre siempre es la del texto genérico: **ningún mensaje que
 * escribe la base llega nunca al mostrador.**
 *
 * Y son los mensajes que más falta hacen. La 0029 los redactó uno por
 * uno para quien está atendiendo — "No tiene una membresía vigente para
 * el 15/09 — asignale un plan antes de reservarle esa clase" — y en
 * pantalla se lee "No se pudo crear la reserva", que no dice qué hacer.
 *
 * Descubierto al probar la reserva de un cliente sin membresía (15/09).
 *
 * Exportada desde la 0090: Productos (lib/inventario-api.ts) muestra los
 * mensajes de sus funciones con la misma red.
 */
export function errorDeLaBase(error: { message?: string } | null, sino: string): Error {
  const msg = error?.message?.trim()
  if (!msg) return new Error(sino)

  // Un rechazo de RLS no tiene mensaje escrito por nadie: Postgres dice
  // "new row violates row-level security policy \"nombre\" for table
  // \"tabla\"". Eso apareció en pantalla el 17/09, a una profesora que
  // quiso deshacer una marca de asistencia. Cuando la base tiene un motivo
  // escrito —"Ya usó las 2 clases de su plan"— hay que mostrarlo; cuando
  // lo que hay es el texto interno del motor, no: no le dice nada a nadie
  // y encima nombra políticas y tablas.
  //
  // La pantalla igual no tendría que haber ofrecido la acción. Esto es la
  // red de abajo, para cuando se nos escape otra.
  if (/row-level security policy/i.test(msg)) {
    return new Error('Tu rol no tiene permiso para esta acción.')
  }
  return new Error(msg)
}

/**
 * Cómo se apartó esta reserva de la común, en una etiqueta.
 *
 * El estudio pidió distinguir "claramente" la clase habitual de la
 * recuperada, la cancelada y el no show. El estado solo no alcanza:
 * dos reservas canceladas se leen igual en pantalla y una perdió la
 * clase y la otra no. Esto es lo que va al lado del estado.
 *
 * Devuelve null para la reserva de todos los días, que es la mayoría y
 * no necesita que le expliquen nada.
 */
/**
 * Qué pasó con una clase reservada, y si le contó del plan.
 *
 * ESPEJA `consumo_contadas` (0046, sobre la 0029), que es la función con
 * la que la base calcula `classes_used`. Si mañana cambia qué consume,
 * **las dos tienen que cambiar juntas**: es la misma advertencia que la
 * 0046 le dejó escrita a `recupero_elegible`, y acá importa más, porque
 * esto es lo que la clienta va a usar para auditar su propio contador. Una
 * lista que no suma lo que dice el número de arriba es peor que no tener
 * lista.
 *
 * La regla, tal cual está en la base:
 *
 *   cuenta si  membership_id = ese período
 *         y    no es un recupero
 *         y    el estudio no suspendió ese día
 *         y    (confirmada | asistió
 *               | ausente y la ausencia consume
 *               | cancelada fuera de plazo)
 *
 * Las que entraron por excepción no aparecen en ningún período: la base
 * las deja con `membership_id` nulo, así que el filtro del período las
 * excluye solo.
 */
/**
 * ¿Es una clase suelta (0099)?
 *
 * Entra por el mismo carril que una excepción autorizada —sin plan y sin
 * descontar—, y lo que la distingue es el motivo, que lo escribe la base
 * en `anotar_clase_suelta`. Si cambia allá, cambia acá.
 */
export function esClaseSuelta(r: Pick<Reservation, 'overrideReason'>): boolean {
  return r.overrideReason === 'Clase suelta'
}

export interface SuerteDeLaClase {
  /** Si esta clase le descontó del plan. */
  conto: boolean
  etiqueta: string
  detalle?: string
}

export function suerteDeLaReserva(
  r: Reservation,
  opts: { suspendida: boolean; ausenciaConsume: boolean; hoy?: string }
): SuerteDeLaClase {
  if (opts.suspendida) {
    return {
      conto: false,
      etiqueta: 'Suspendida',
      detalle: 'El estudio suspendió la clase, así que no te la contamos',
    }
  }
  if (r.recoversReservationId) {
    return {
      conto: false,
      etiqueta: 'Recuperada',
      detalle: 'Es la recuperación de una clase que ya habías perdido, no te contó de nuevo',
    }
  }
  if (esClaseSuelta(r)) {
    return r.status === 'cancelada'
      ? { conto: false, etiqueta: 'Cancelada', detalle: 'Era una clase suelta, aparte de tu plan' }
      : { conto: false, etiqueta: 'Clase suelta', detalle: 'Se paga aparte y no se descuenta de ningún plan' }
  }
  if (r.overrideReason) {
    return { conto: false, etiqueta: 'Excepción', detalle: 'Entró por excepción y no se descontó de ningún plan' }
  }
  if (r.status === 'cancelada') {
    // Tres clasificaciones desde la 0076, no dos. La del medio es la que
    // no existía: avisó a tiempo, pero ya había gastado sus devoluciones
    // del período. Sin esta rama caía en el `else` y la pantalla le decía
    // "la clase volvió a tu plan" sobre una clase que se le cobró.
    if (r.cancelKind === 'fuera de plazo') {
      return { conto: true, etiqueta: 'Cancelada tarde', detalle: 'Fuera del plazo, así que la clase se perdió' }
    }
    if (r.cancelKind === 'en plazo sin cupo') {
      return {
        conto: true,
        etiqueta: 'Cancelada sin devolución',
        detalle: 'Avisaste a tiempo, pero ya habías usado tus devoluciones de este plan',
      }
    }
    return { conto: false, etiqueta: 'Cancelada', detalle: 'Cancelaste a tiempo y la clase volvió a tu plan' }
  }
  if (r.status === 'asistió') return { conto: true, etiqueta: 'Viniste' }
  if (r.status === 'ausente') {
    return opts.ausenciaConsume
      ? { conto: true, etiqueta: 'No viniste', detalle: 'Sin avisar, así que la clase se contó' }
      : { conto: false, etiqueta: 'No viniste', detalle: 'No te la contamos' }
  }
  if (r.status === 'lista de espera') {
    return { conto: false, etiqueta: 'En espera', detalle: 'Todavía no tenés lugar, así que no se descontó' }
  }
  if (r.status === 'confirmada') {
    // Cuenta desde que reservó. Si la fecha ya pasó y nadie la marcó, se
    // dice: es información de ella y explica el contador.
    const hoy = opts.hoy ?? hoyISO()
    return r.date < hoy
      ? { conto: true, etiqueta: 'Sin marcar', detalle: 'Ese día no se tomó asistencia' }
      : { conto: true, etiqueta: 'Reservada', detalle: 'La clase se descuenta al reservar' }
  }
  // Un estado que el tipo no conoce. La base admite 'ofrecida' (0022) y
  // `ReservationStatus` no la lista, así que para el compilador esto no
  // pasa nunca — pero si pasa, no se cuenta: inventar "Reservada" acá
  // sería sumarle una clase que la base no sumó.
  return { conto: false, etiqueta: 'Sin definir' }
}

export function formaDeLaReserva(
  r: Reservation
): { texto: string; tono: 'info' | 'aviso' | 'neutro' } | null {
  if (r.recoversReservationId) return { texto: 'Recuperada', tono: 'info' }
  if (esClaseSuelta(r)) return { texto: 'Clase suelta', tono: 'info' }
  if (r.overrideReason) return { texto: 'Excepción autorizada', tono: 'aviso' }
  if (r.status === 'cancelada' && r.cancelKind === 'fuera de plazo')
    return { texto: 'Fuera de plazo · perdió la clase', tono: 'aviso' }
  // La tercera de la 0076. El mostrador tiene que poder distinguirla de
  // la de arriba con la clienta enfrente: acá no llegó tarde, avisó bien
  // y aun así la perdió — y si reclama, la respuesta es otra.
  if (r.status === 'cancelada' && r.cancelKind === 'en plazo sin cupo')
    return { texto: 'En plazo · sin devoluciones, perdió la clase', tono: 'aviso' }
  if (r.status === 'cancelada' && r.cancelKind === 'en plazo')
    return { texto: 'En plazo · se le devolvió', tono: 'neutro' }
  return null
}

/**
 * Cómo entra esta reserva, cuando no es la de todos los días (0046).
 *
 * Las dos son excluyentes y la base lo hace cumplir: un recupero repone
 * una clase ya cobrada y una excepción entra sin plan, así que pedir las
 * dos juntas no quiere decir nada.
 */
export interface ReservationOptions {
  /** La clase perdida que esta reserva repone. Pide `reservas.crear`. */
  recovers?: string
  /**
   * El motivo por el que se la anota igual con la membresía vencida o
   * sin clases. Pide `reservas.excepcion`, y la clienta lo lee desde su
   * portal: se escribe pensando en eso.
   */
  overrideReason?: string
}

export async function createReservation(
  studentId: string,
  classId: string,
  date: string,
  status: 'confirmada' | 'lista de espera' = 'confirmada',
  opts: ReservationOptions = {}
): Promise<void> {
  const { error } = await supabase.from('reservations').insert({
    student_id: studentId,
    class_id: classId,
    date,
    status,
    // Van solo si vienen: mandar la columna en null contra una base sin
    // la 0046 corrida da error de columna inexistente, y el resto del
    // sistema tiene que seguir andando igual hasta que se aplique.
    ...(opts.recovers ? { recovers_reservation_id: opts.recovers } : {}),
    ...(opts.overrideReason ? { override_reason: opts.overrideReason } : {}),
  })
  if (!error) return

  // La 0046 todavía no corrió y alguien pidió un recupero o una
  // excepción. Se dice qué pasa en vez de dejar el error crudo de
  // Postgres, que habla de una columna que nadie escribió a mano.
  if (error.code === '42703' && (opts.recovers || opts.overrideReason)) {
    throw new Error(
      opts.recovers
        ? 'Para registrar una recuperación falta correr la migración 0046.'
        : 'Para autorizar una excepción falta correr la migración 0046.'
    )
  }
  // Acá viven los rechazos del trigger de consumo (0029 + 0046): sin
  // membresía vigente, sin clases, sin permiso para la excepción. Van
  // con su texto, que es el que le dice al mostrador qué hacer.
  if (error.code !== '23505') throw errorDeLaBase(error, 'No se pudo crear la reserva')

  // Un recupero o una excepción sobre una clase donde ya tiene una
  // reserva cancelada no se resuelve reactivando: reactivar_reserva solo
  // cambia el estado y perdería en silencio el motivo o el puntero a la
  // clase perdida, que es justo lo que la hace distinta.
  if (opts.recovers || opts.overrideReason) {
    throw new Error(
      'Ya tiene una reserva en esa clase. Elegí otro horario para la recuperación.'
    )
  }

  // La restricción única de (cliente, clase, fecha) no mira el estado, así
  // que una reserva cancelada bloquea anotarse de nuevo en esa misma
  // clase. Pasa todo el tiempo: cancela, se le libera la tarde y quiere
  // volver. Se reactiva la fila que ya está, que además conserva su
  // historia (0031).
  const { data: previa } = await supabase
    .from('reservations')
    .select('id, status')
    .eq('student_id', studentId)
    .eq('class_id', classId)
    .eq('date', date)
    .maybeSingle()

  if (previa?.status === 'cancelada') {
    const { error: reError } = await supabase.rpc('reactivar_reserva', {
      p_reserva: previa.id,
      p_estado: status,
    })
    // PGRST202 = falta correr la 0031. Se avisa qué pasa, no se calla.
    if (reError?.code === 'PGRST202') {
      throw new Error(
        'Ya tiene una reserva cancelada en esa clase. Para reactivarla falta correr la migración 0031.'
      )
    }
    if (reError) throw errorDeLaBase(reError, 'No se pudo reactivar la reserva')
    return
  }

  throw new Error('Ese cliente ya tiene una reserva para esa clase.')
}

export async function updateReservationStatus(
  reservationId: string,
  status: Reservation['status']
): Promise<void> {
  const { error } = await supabase.from('reservations').update({ status }).eq('id', reservationId)
  // Cancelar dispara la clasificación en plazo / fuera de plazo (0029) y
  // marcar asistencia toca el consumo: los dos pueden rechazar con un
  // texto propio, y ese texto es el que tiene que ver el mostrador.
  if (error) throw errorDeLaBase(error, 'No se pudo cambiar el estado de la reserva')
}

/**
 * El descuento de la clase ya no vive acá.
 *
 * Hasta la 0029 lo hacía el navegador: markAttendance sumaba uno a
 * classes_used y undoAttendance restaba. Elegían la membresía con una
 * consulta suelta —la más reciente que siguiera vigente— así que si la
 * cliente renovaba en el medio, la clase se le devolvía a la membresía
 * equivocada. Y como reservar no descontaba nada, se podía reservar de
 * más sin que ningún lado avisara.
 *
 * Ahora lo hace la base: descuenta al reservar, valida el saldo antes de
 * aceptar y recalcula el contador en vez de sumar y restar, que es lo que
 * hace imposible el doble cobro. Marcar asistencia pasó a ser lo que
 * dice: un cambio de estado, con updateReservationStatus.
 */

// ---------------------------------------------------------------
// Mercado Pago (las llamadas a la API de MP pasan por /api/mp/*
// del servidor; acá solo viaja el JWT del usuario logueado)
// ---------------------------------------------------------------
async function mpApi<T>(path: string, body?: object): Promise<T> {
  const { data: { session } } = await supabase.auth.getSession()
  if (!session) throw new Error('Sesión expirada, volvé a ingresar')

  const res = await fetch(`/api/mp/${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${session.access_token}`,
    },
    body: JSON.stringify(body ?? {}),
  })
  const json = await res.json().catch(() => null)
  if (!res.ok) {
    throw new Error(json?.error ?? `Error del servidor (${res.status})`)
  }
  return json as T
}

export interface MpSettings {
  accessToken: string
  publicKey: string
}

export async function getMpSettings(): Promise<MpSettings> {
  const { data, error } = await supabase
    .from('app_settings')
    .select('key, value')
    .in('key', ['mp_access_token', 'mp_public_key'])
  if (error) throw error
  const map = new Map((data ?? []).map((r) => [r.key, r.value]))
  return {
    accessToken: map.get('mp_access_token') ?? '',
    publicKey: map.get('mp_public_key') ?? '',
  }
}

export async function saveMpSettings(settings: MpSettings): Promise<void> {
  const { error } = await supabase.from('app_settings').upsert([
    { key: 'mp_access_token', value: settings.accessToken.trim(), updated_at: new Date().toISOString() },
    { key: 'mp_public_key', value: settings.publicKey.trim(), updated_at: new Date().toISOString() },
  ])
  if (error) throw error
}

export interface MpAccountInfo {
  nickname: string
  email: string
  site: string
}

/** Valida credenciales contra MP; si no se pasa token usa el guardado. */
export async function testMpConnection(accessToken?: string): Promise<MpAccountInfo> {
  return mpApi<MpAccountInfo>('test', accessToken ? { accessToken } : {})
}

/** Genera (o recupera) el link de pago de un pago pendiente. */
export async function createMpLink(paymentId: string): Promise<string> {
  const { link } = await mpApi<{ link: string }>('create-link', { paymentId })
  return link
}

/** Acredita en la base los links ya pagados en MP. Devuelve cuántos acreditó. */
export async function syncMpPayments(): Promise<number> {
  const { updated } = await mpApi<{ updated: number }>('sync')
  return updated
}

// ---------------------------------------------------------------
// Profesores
// ---------------------------------------------------------------
export interface TeacherInput {
  name: string
  disciplines: Discipline[]
  phone: string
  email: string
  color: string
  /**
   * Los cuatro de la ficha laboral (0053). Opcionales porque la columna
   * puede no existir: la migración se corre a mano, y hasta entonces
   * guardar una profesora tiene que seguir funcionando.
   */
  fechaIngreso?: string | null
  fechaBaja?: string | null
  dni?: string
  notasLaborales?: string
}

/**
 * Las fechas laborales van aparte del resto: si la 0053 no corrió, la
 * columna no existe y el insert entero falla. Se separa para poder
 * reintentar sin ellas en vez de perder el alta.
 *
 * El DNI y las notas ya no están acá: desde la 0061 viven en
 * `teacher_private`, y se guardan con `guardarFichaPrivada`.
 */
function filaTeacher(input: TeacherInput, conLaboral: boolean) {
  const base = {
    name: input.name,
    disciplines: input.disciplines,
    phone: input.phone,
    email: input.email,
    color: input.color,
  }
  if (!conLaboral) return base
  return {
    ...base,
    fecha_ingreso: input.fechaIngreso || null,
    fecha_baja: input.fechaBaja || null,
  }
}

/**
 * El DNI y las notas laborales, en su tabla aparte (0061).
 *
 * Se escribe siempre que el formulario los mande —también vacíos, que es
 * cómo se borra un dato cargado—, y no se escribe nada si el formulario
 * no los trae, para no crear una fila vacía por cada profesora.
 *
 * Si la tabla todavía no existe (42P01 / PGRST205) se sigue sin ella: el
 * resto del alta ya se guardó y no tiene por qué caerse con esto.
 */
async function guardarFichaPrivada(teacherId: string, input: TeacherInput): Promise<void> {
  if (input.dni === undefined && input.notasLaborales === undefined) return
  const { error } = await supabase.from('teacher_private').upsert(
    {
      teacher_id: teacherId,
      dni: input.dni ?? '',
      notas_laborales: input.notasLaborales ?? '',
    },
    { onConflict: 'teacher_id' }
  )
  if (!error) return
  if (error.code === '42P01' || error.code === 'PGRST205') return
  throw errorDeLaBase(error, 'Se guardó la profesora, pero no el DNI ni las notas laborales')
}

export async function createTeacher(input: TeacherInput): Promise<void> {
  // Con `select`: hace falta el id para escribir la ficha privada.
  let { data, error } = await supabase
    .from('teachers')
    .insert(filaTeacher(input, true))
    .select('id')
    .single()
  // 42703 = la 0053 no corrió: se reintenta sin las fechas laborales.
  if (error?.code === '42703') {
    ;({ data, error } = await supabase
      .from('teachers')
      .insert(filaTeacher(input, false))
      .select('id')
      .single())
  }
  if (error) throw errorDeLaBase(error, 'No se pudo guardar la profesora')
  if (data?.id) await guardarFichaPrivada(data.id, input)
}

export async function updateTeacher(id: string, input: TeacherInput): Promise<void> {
  let { error } = await supabase.from('teachers').update(filaTeacher(input, true)).eq('id', id)
  if (error?.code === '42703') {
    ;({ error } = await supabase.from('teachers').update(filaTeacher(input, false)).eq('id', id))
  }
  if (error) throw errorDeLaBase(error, 'No se pudo guardar la profesora')
  await guardarFichaPrivada(id, input)
}

export async function deactivateTeacher(id: string): Promise<void> {
  const { error } = await supabase.from('teachers').update({ active: false }).eq('id', id)
  if (error) throw error
}

// ---------------------------------------------------------------
// Salas
// ---------------------------------------------------------------
export async function createRoom(name: string): Promise<void> {
  const { error } = await supabase.from('rooms').insert({ name: name.trim() })
  if (error) {
    if (error.code === '23505') throw new Error('Ya existe una sala con ese nombre')
    throw error
  }
}

/** Renombra la sala y actualiza en cascada las clases que la usan. */
export async function renameRoom(id: string, oldName: string, newName: string): Promise<void> {
  const { error } = await supabase.from('rooms').update({ name: newName.trim() }).eq('id', id)
  if (error) {
    if (error.code === '23505') throw new Error('Ya existe una sala con ese nombre')
    throw error
  }
  const { error: cascadeError } = await supabase
    .from('class_sessions')
    .update({ room: newName.trim() })
    .eq('room', oldName)
  if (cascadeError) throw cascadeError
}

export async function deactivateRoom(id: string): Promise<void> {
  const { error } = await supabase.from('rooms').update({ active: false }).eq('id', id)
  if (error) throw error
}

// ---------------------------------------------------------------
// Disciplinas (catálogo editable — migración 0011)
// ---------------------------------------------------------------
export interface DisciplineInput {
  name: string
  color: string
  bgColor: string
  textColor: string
  blurb: string
}

function disciplineRow(input: DisciplineInput) {
  return {
    name: input.name.trim(),
    color: input.color,
    bg_color: input.bgColor,
    text_color: input.textColor,
    blurb: input.blurb.trim(),
  }
}

export async function createDiscipline(input: DisciplineInput): Promise<void> {
  const { error } = await supabase.from('disciplines').insert(disciplineRow(input))
  if (error) {
    if (error.code === '23505') throw new Error('Ya existe una disciplina con ese nombre')
    throw error
  }
}

/**
 * Renombra la disciplina y arrastra el cambio a clases, planes y profesores.
 * Las tres tablas guardan el nombre como texto (igual que las salas), así que
 * la cascada la hace la app.
 */
/**
 * Renombrar una disciplina arrastra el nombre a class_sessions, plans y
 * teachers, porque los catálogos guardan texto y no una clave foránea.
 *
 * Desde la 0025 eso lo hace una función en la base, en una transacción: o
 * cambia todo o no cambia nada. El camino de abajo es el de antes, y
 * queda solo para el rato en que la migración todavía no corrió — hace
 * las mismas cuatro escrituras sueltas, con el mismo riesgo de dejar la
 * disciplina renombrada y las clases apuntando al nombre viejo.
 */
export async function updateDiscipline(
  id: string,
  oldName: string,
  input: DisciplineInput
): Promise<void> {
  const row = disciplineRow(input)

  const { error: rpcError } = await supabase.rpc('editar_disciplina', {
    p_id: id,
    p_nombre: row.name,
    p_color: row.color,
    p_bg_color: row.bg_color,
    p_text_color: row.text_color,
    p_blurb: row.blurb,
  })
  if (!rpcError) return
  if (rpcError.code === '23505') throw new Error('Ya existe una disciplina con ese nombre')
  // PGRST202 = la función no existe todavía. Cualquier otro error es real.
  if (rpcError.code !== 'PGRST202') throw rpcError

  const { error } = await supabase.from('disciplines').update(row).eq('id', id)
  if (error) {
    if (error.code === '23505') throw new Error('Ya existe una disciplina con ese nombre')
    throw error
  }
  if (row.name === oldName) return

  const { error: classError } = await supabase
    .from('class_sessions')
    .update({ discipline: row.name })
    .eq('discipline', oldName)
  if (classError) throw classError

  // plans.disciplines y teachers.disciplines son arrays de texto: se
  // reemplaza el valor viejo en las filas que lo contienen.
  for (const table of ['plans', 'teachers'] as const) {
    const { data: rows, error: readError } = await supabase
      .from(table)
      .select('id, disciplines')
      .contains('disciplines', [oldName])
    if (readError) throw readError
    for (const r of rows ?? []) {
      const next = (r.disciplines as string[]).map((d) => (d === oldName ? row.name : d))
      const { error: writeError } = await supabase
        .from(table)
        .update({ disciplines: next })
        .eq('id', r.id)
      if (writeError) throw writeError
    }
  }
}

/** Baja lógica: las clases y los planes que la usan siguen intactos. */
export async function deactivateDiscipline(id: string): Promise<void> {
  const { error } = await supabase.from('disciplines').update({ active: false }).eq('id', id)
  if (error) throw error
}

// ---------------------------------------------------------------
// Medios de pago (catálogo editable — migración 0011)
// ---------------------------------------------------------------
export async function createPaymentMethod(code: string, name: string): Promise<void> {
  const clean = code
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '_')
  if (!clean) throw new Error('El código no puede quedar vacío')
  const { error } = await supabase
    .from('payment_methods')
    .insert({ code: clean, name: name.trim(), is_manual: true, sort_order: 99 })
  if (error) {
    if (error.code === '23505') throw new Error('Ya existe un medio de pago con ese código')
    throw error
  }
}

export async function renamePaymentMethod(code: string, name: string): Promise<void> {
  const { error } = await supabase.from('payment_methods').update({ name: name.trim() }).eq('code', code)
  if (error) throw error
}

/**
 * El descuento o recargo del medio de pago (0028). Si la migración no
 * corrió, la base no conoce la columna y se avisa en vez de fallar mudo.
 */
export async function setPaymentMethodAjuste(code: string, ajustePct: number): Promise<void> {
  const { error } = await supabase
    .from('payment_methods')
    .update({ ajuste_pct: ajustePct })
    .eq('code', code)
  if (error) {
    if (/ajuste_pct/.test(error.message)) {
      throw new Error('Falta correr la migración 0028 para poder ajustar precios por medio de pago')
    }
    throw error
  }
}

export async function setPaymentMethodActive(code: string, active: boolean): Promise<void> {
  const { error } = await supabase.from('payment_methods').update({ active }).eq('code', code)
  if (error) throw error
}

// ---------------------------------------------------------------
// Parámetros del negocio (studio_settings — migración 0011)
// ---------------------------------------------------------------
/**
 * Prender o apagar una regla (0081).
 *
 * Aparte de `saveSettings` a propósito: cambiar el VALOR de un parámetro
 * y cambiar si RIGE son dos decisiones distintas, y la segunda le cambia
 * el comportamiento al sistema para todas las clientas en el momento en
 * que se aprieta. Mezclarlas en el guardado por lotes haría que prender
 * una regla se confunda con corregir un número.
 *
 * No hay chequeo de permiso acá: lo exige la política `config: editar`
 * de la 0013, que pide `can('config.editar')`. Si no lo tiene, la base
 * devuelve cero filas tocadas y esta función lo dice.
 */
export async function setSettingRige(key: string, rige: boolean): Promise<void> {
  const { data, error } = await supabase
    .from('studio_settings')
    .update({ rige })
    .eq('key', key)
    .select('key')
  if (error) throw errorDeLaBase(error, 'No se pudo cambiar la vigencia de la regla')
  // Un update que no toca ninguna fila vuelve sin error: RLS filtra filas,
  // no las rechaza. Sin esto, apagar una regla sin permiso se vería como
  // si hubiera funcionado hasta recargar.
  if (!data || data.length === 0) {
    throw new Error('Tu rol no tiene permiso para cambiar la vigencia de esta regla.')
  }
}

/**
 * Guarda solo las claves que cambiaron.
 *
 * Mira las filas por lo mismo que `setSettingRige`: desde la 0087 sólo el
 * admin tiene `config.editar`, y una pestaña de recepción abierta desde
 * antes de la migración seguiría mostrando "Guardado" sin haber guardado.
 */
export async function saveSettings(changes: Record<string, string>): Promise<void> {
  const entries = Object.entries(changes)
  if (!entries.length) return
  for (const [key, value] of entries) {
    const { data, error } = await supabase
      .from('studio_settings')
      .update({ value })
      .eq('key', key)
      .select('key')
    if (error) throw errorDeLaBase(error, 'No se pudo guardar')
    if (!data || data.length === 0) {
      throw new Error('Tu rol no tiene permiso para cambiar los parámetros del negocio.')
    }
  }
}

// ---------------------------------------------------------------
// Clases (agenda semanal)
// ---------------------------------------------------------------
export interface ClassInput {
  title: string
  discipline: Discipline
  teacherId: string
  dayOfWeek: number
  startTime: string // HH:MM
  durationMinutes: number
  capacity: number
  room: string
  color: string
  kind?: ClassKind
  /** Fecha del evento; solo para las especiales (migración 0017) */
  date?: string | null
  description?: string
  level?: string
  price?: number | null
  requirements?: string
  bookable?: boolean
}

/** Las columnas de 0017 se mandan solo si vienen, así el alta sigue
 *  funcionando aunque la migración todavía no haya corrido. */
function classExtras(input: ClassInput): Record<string, unknown> {
  const extras: Record<string, unknown> = {}
  if (input.kind !== undefined) extras.kind = input.kind
  if (input.date !== undefined) extras.date = input.date || null
  if (input.description !== undefined) extras.description = input.description
  if (input.level !== undefined) extras.level = input.level
  if (input.price !== undefined) extras.price = input.price
  if (input.requirements !== undefined) extras.requirements = input.requirements
  if (input.bookable !== undefined) extras.bookable = input.bookable
  return extras
}

function classRow(input: ClassInput) {
  return {
    title: input.title,
    discipline: input.discipline,
    teacher_id: input.teacherId,
    day_of_week: input.dayOfWeek,
    start_time: input.startTime,
    duration_minutes: input.durationMinutes,
    capacity: input.capacity,
    room: input.room,
    color: input.color,
    ...classExtras(input),
  }
}

export async function createClassSession(input: ClassInput): Promise<void> {
  const { error } = await supabase.from('class_sessions').insert(classRow(input))
  if (error) throw error
}

export async function updateClassSession(id: string, input: ClassInput): Promise<void> {
  const { error } = await supabase.from('class_sessions').update(classRow(input)).eq('id', id)
  if (error) throw error
}

/** La clase deja de aparecer en la agenda; el historial de reservas se conserva. */
export async function deactivateClassSession(id: string): Promise<void> {
  const { error } = await supabase.from('class_sessions').update({ active: false }).eq('id', id)
  if (error) throw error
}

/**
 * Vincula una profesora con la cuenta que usa para entrar. Es lo que hace
 * que my_teacher_ids() y my_class_ids() (0012) devuelvan algo, y por lo
 * tanto lo que permite que "ver solo mis clases" signifique algo. Nulo
 * desvincula.
 */
export async function setTeacherUser(teacherId: string, userId: string | null): Promise<void> {
  const { error } = await supabase
    .from('teachers')
    .update({ user_id: userId })
    .eq('id', teacherId)
  if (error) {
    // La columna es unique: una cuenta no puede ser dos profesoras.
    if (error.code === '23505') throw new Error('Esa cuenta ya está vinculada a otra profesora')
    throw error
  }
}

// ---------------------------------------------------------------
// Usuarios del sistema (solo admin)
// ---------------------------------------------------------------
export async function fetchProfiles(): Promise<Profile[]> {
  const { data, error } = await supabase
    .from('profiles')
    // select('*') y no una lista de columnas: así no se rompe si la
    // migración 0015 (columna active) todavía no corrió.
    .select('*')
    .order('created_at')
  if (error) throw error
  return (data ?? []).map((p) => ({
    id: p.id,
    fullName: p.full_name,
    email: p.email ?? '',
    role: p.role as Role,
    // Si la migración 0015 no corrió todavía, todos figuran activos
    active: p.active ?? true,
  }))
}

/**
 * Los endpoints de administración, con el token al día.
 *
 * Estos pedidos arman el `Authorization` a mano, así que —al revés que
 * las consultas normales, que las renueva el cliente de Supabase solo—
 * mandaban el token guardado tal como estuviera. Una pantalla que lleva
 * horas abierta tiene el token vencido, el servidor contesta 401 y la
 * persona veía **"No autenticado"**: jerga nuestra, en medio de un
 * formulario, sin decirle qué hacer. Le pasó al estudio el 17/09
 * intentando crear el acceso de una clienta.
 *
 * Ahora, ante un 401, se renueva la sesión y se reintenta una vez. Si
 * sigue rechazando, el mensaje dice lo único que sirve: volver a entrar.
 */
async function adminApi<T>(
  body: object,
  method: 'POST' | 'PUT' | 'PATCH' | 'DELETE' = 'POST'
): Promise<T> {
  const VENCIDA = 'Tu sesión venció. Cerrá sesión, volvé a entrar y probá de nuevo.'

  const pedir = (token: string) =>
    fetch('/api/admin/users', {
      method,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(body),
    })

  const { data: { session } } = await supabase.auth.getSession()
  if (!session) throw new Error(VENCIDA)

  let res = await pedir(session.access_token)
  if (res.status === 401) {
    // Un reintento y no más: si el refresh token también venció, insistir
    // sólo demora el cartel que le dice qué hacer.
    const { data: renovada } = await supabase.auth.refreshSession()
    if (renovada.session) res = await pedir(renovada.session.access_token)
  }

  const json = await res.json().catch(() => null)
  if (!res.ok) {
    if (res.status === 401) throw new Error(VENCIDA)
    // El código y la respuesta viajan con el error para que la pantalla
    // decida por ellos y no por el texto: `puedeBlanquear` es lo que hace
    // aparecer "Blanquear la contraseña".
    throw Object.assign(new Error(json?.error ?? `Error del servidor (${res.status})`), {
      status: res.status,
      datos: json ?? {},
    })
  }
  return json as T
}

export async function createSystemUser(input: {
  email: string
  /**
   * Opcional para una clienta: desde el 17/09 su acceso nace con el DNI de
   * la ficha como contraseña, y el servidor lo lee de ahí —no de acá— para
   * que el navegador no pueda elegir la clave de una cuenta ajena. Para el
   * staff sigue siendo obligatoria.
   */
  password?: string
  fullName: string
  role: Role
  /** si se pasa, vincula la cuenta creada con esta ficha de alumno */
  studentId?: string
  /**
   * si se pasa, vincula la cuenta con esta profesora. Sin el vínculo la
   * cuenta entra pero el sistema no sabe qué clases son suyas, así que
   * "ver solo mis clases" no puede funcionar por más permiso que se le dé.
   */
  teacherId?: string
}): Promise<ResultadoAcceso> {
  const r = await adminApi<{ ok: boolean; mailEnviado?: boolean; mailMotivo?: string | null }>(input)
  return { mailEnviado: Boolean(r?.mailEnviado), mailMotivo: r?.mailMotivo ?? null }
}

/**
 * Qué pasó con el mail, y por qué cuando no pasó.
 *
 * `mailEnviado: false` con `mailMotivo: null` no puede existir: si el mail
 * no salió, el servidor siempre dice por qué. Sin eso, el mostrador sólo
 * veía "no se pudo enviar" y el arreglo —que puede estar en Vercel, en
 * Resend o en la ficha— había que adivinarlo (17/09).
 */
export interface ResultadoAcceso {
  mailEnviado: boolean
  mailMotivo: string | null
}

/**
 * Volver a mandarle el mail de acceso a una clienta que ya tiene cuenta.
 *
 * El servidor rechaza el reenvío si ella ya eligió su contraseña, porque
 * el mail dice que la clave es su documento. Ese rechazo llega con su
 * texto y es lo que hay que mostrar.
 */
export async function reenviarAcceso(studentId: string): Promise<ResultadoAcceso> {
  const r = await adminApi<{ ok: boolean; mailEnviado?: boolean; mailMotivo?: string | null }>(
    { studentId },
    'PUT'
  )
  return { mailEnviado: Boolean(r?.mailEnviado), mailMotivo: r?.mailMotivo ?? null }
}

/**
 * Blanquear la contraseña de una clienta que ya eligió la suya y no puede
 * entrar: vuelve a ser su documento, con el cambio obligatorio al entrar,
 * y le llega un mail avisándole a la dirección con la que entra. Deja una
 * línea en la bitácora; si la base no deja escribirla, no se blanquea.
 */
export async function blanquearClaveClienta(
  studentId: string
): Promise<ResultadoAcceso & { usuario: string | null; fichaDistinta: string | null }> {
  const r = await adminApi<{
    ok: boolean
    mailEnviado?: boolean
    mailMotivo?: string | null
    usuario?: string | null
    fichaDistinta?: string | null
  }>({ studentId, forzar: true }, 'PUT')
  return {
    mailEnviado: Boolean(r?.mailEnviado),
    mailMotivo: r?.mailMotivo ?? null,
    // Con qué mail entra: el de la CUENTA, que el blanqueo no cambia y que
    // puede no ser el de la ficha.
    usuario: r?.usuario ?? null,
    fichaDistinta: r?.fichaDistinta ?? null,
  }
}

/**
 * Blanquear la clave de alguien del staff con una temporal que elige el
 * admin; al entrar la tiene que cambiar. Sólo admin (`usuarios.crear_staff`).
 */
export async function blanquearClaveStaff(userId: string, password: string): Promise<void> {
  await adminApi<{ ok: boolean }>({ userId, password }, 'PUT')
}

// ---------------------------------------------------------------
// Portal del alumno
// ---------------------------------------------------------------
export interface Occupancy {
  confirmed: number
  waitlist: number
}

/** Ocupación por clase para una semana; clave `${classId}|${date}`. */
export async function fetchWeekOccupancy(weekStart: string): Promise<Map<string, Occupancy>> {
  const map = new Map<string, Occupancy>()
  try {
    const { data } = await supabase
      .from('class_occupancy')
      .select('*')
      .gte('date', weekStart)
      .lte('date', addDays(weekStart, 6))
    for (const row of data ?? []) {
      map.set(`${row.class_id}|${row.date}`, {
        confirmed: Number(row.confirmed),
        waitlist: Number(row.waitlist),
      })
    }
  } catch {
    // vista inexistente (migración 0005 pendiente): cupos desconocidos
  }
  return map
}

export async function reactivateSystemUser(userId: string): Promise<void> {
  // Pasa por adminApi como el resto: armaba su propio fetch y mandaba un
  // token vacío cuando no había sesión, o sea el mismo 401 con el mismo
  // texto interno en pantalla.
  await adminApi({ userId }, 'PATCH')
}

/** Da de baja el acceso: el perfil se conserva y el login queda bloqueado. */
export async function deleteSystemUser(userId: string): Promise<void> {
  await adminApi({ userId }, 'DELETE')
}

export async function updateUserRole(userId: string, role: Role): Promise<void> {
  const { error } = await supabase.from('profiles').update({ role }).eq('id', userId)
  if (error) throw error
}

// ---------------------------------------------------------------
// Notificaciones (migración 0007)
// ---------------------------------------------------------------

/** Últimas notificaciones visibles para el usuario, con su estado de lectura. */
export async function fetchNotifications(userId: string): Promise<AppNotification[]> {
  const [notifRes, readsRes] = await Promise.all([
    supabase.from('notifications').select('*').order('created_at', { ascending: false }).limit(30),
    supabase.from('notification_reads').select('notification_id').eq('user_id', userId),
  ])
  if (notifRes.error) throw notifRes.error
  const readSet = new Set((readsRes.data ?? []).map((r) => r.notification_id))
  return (notifRes.data ?? []).map((n) => ({
    id: n.id,
    type: n.type,
    title: n.title,
    body: n.body,
    studentId: n.student_id,
    paymentId: n.payment_id,
    createdAt: n.created_at,
    read: readSet.has(n.id),
  }))
}

export async function markNotificationsRead(userId: string, ids: string[]): Promise<void> {
  if (ids.length === 0) return
  const { error } = await supabase.from('notification_reads').upsert(
    ids.map((id) => ({ notification_id: id, user_id: userId })),
    { onConflict: 'notification_id,user_id', ignoreDuplicates: true }
  )
  if (error) throw error
}

/** Una cuenta a la que la clienta puede transferir (0089). */
export interface CuentaParaTransferir {
  name: string
  bankName: string
  holder: string
  alias: string
  cbu: string
}

/**
 * Los alias y CBU que el estudio cargó en Configuración → Cuentas, para
 * mostrarle a la clienta a dónde transferir. Sin la 0089 la vista no existe
 * y vuelve vacío: el portal sigue diciendo lo de siempre, sin datos.
 */
export async function fetchCuentasParaTransferir(): Promise<CuentaParaTransferir[]> {
  const { data, error } = await supabase.from('cuentas_para_transferir').select('*')
  if (error || !data) return []
  return data.map((c) => ({
    name: c.name ?? '',
    bankName: c.bank_name ?? '',
    holder: c.holder ?? '',
    alias: (c.alias ?? '').trim(),
    cbu: (c.cbu ?? '').trim(),
  }))
}

/**
 * Vuelve un aviso a "no leído": borra la lectura propia. La política de la
 * 0007 deja a cada uno manejar sólo las suyas, así que no toca las de nadie.
 */
export async function markNotificationUnread(userId: string, id: string): Promise<void> {
  const { error } = await supabase
    .from('notification_reads')
    .delete()
    .eq('notification_id', id)
    .eq('user_id', userId)
  if (error) throw error
}

// ---------------------------------------------------------------
// Web Push: suscripción del dispositivo actual
// ---------------------------------------------------------------

function urlBase64ToUint8Array(base64: string): Uint8Array {
  const padding = '='.repeat((4 - (base64.length % 4)) % 4)
  const raw = atob((base64 + padding).replace(/-/g, '+').replace(/_/g, '/'))
  return Uint8Array.from(raw, (c) => c.charCodeAt(0))
}

export function pushSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'Notification' in window &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    Boolean(process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY)
  )
}

async function pushApi(body: object, method: 'POST' | 'DELETE'): Promise<void> {
  const { data: { session } } = await supabase.auth.getSession()
  if (!session) throw new Error('Sesión expirada, volvé a ingresar')
  const res = await fetch('/api/push/subscribe', {
    method,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${session.access_token}`,
    },
    body: JSON.stringify(body),
  })
  if (!res.ok) {
    const json = await res.json().catch(() => null)
    throw new Error(json?.error ?? `Error del servidor (${res.status})`)
  }
}

/**
 * El service worker, con un límite de paciencia.
 *
 * `navigator.serviceWorker.ready` es una promesa que **no resuelve nunca**
 * si el registro falló: no se rechaza, se queda esperando. Y el registro
 * se hace con un `catch` vacío (`install-prompt.tsx`), así que un `/sw.js`
 * que no se pudo registrar dejaba el botón de "Activar avisos" girando
 * para siempre, sin éxito, sin error y sin nada que mirar. Lo encontró el
 * barrido de silencios del 17/09.
 *
 * Diez segundos es mucho más de lo que tarda un registro que va a andar, y
 * mucho menos que "para siempre".
 */
async function serviceWorkerListo(): Promise<ServiceWorkerRegistration> {
  return Promise.race([
    navigator.serviceWorker.ready,
    new Promise<never>((_, reject) =>
      setTimeout(
        () =>
          reject(
            new Error(
              'No se pudo preparar este dispositivo para los avisos. Recargá la página y probá de nuevo.'
            )
          ),
        10_000
      )
    ),
  ])
}

/** true si este dispositivo ya está suscripto a push. */
export async function getPushSubscription(): Promise<PushSubscription | null> {
  if (!pushSupported()) return null
  const reg = await serviceWorkerListo()
  return reg.pushManager.getSubscription()
}

/** Pide permiso, suscribe el dispositivo y lo registra en el servidor. */
export async function enablePush(): Promise<void> {
  if (!pushSupported()) throw new Error('Este navegador no soporta notificaciones push')
  const permission = await Notification.requestPermission()
  if (permission !== 'granted') {
    throw new Error('Permiso de notificaciones denegado')
  }
  const reg = await serviceWorkerListo()
  const subscription =
    (await reg.pushManager.getSubscription()) ??
    (await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY!) as BufferSource,
    }))
  await pushApi({ subscription: subscription.toJSON() }, 'POST')
}

/**
 * Manda un aviso de prueba a este dispositivo, firmado por el servidor.
 * Es la única forma de saber si los avisos llegan (ver /api/push/probar):
 * si falla, el error trae el motivo.
 */
export async function probarAvisoEnEsteDispositivo(): Promise<void> {
  const subscription = await getPushSubscription()
  if (!subscription) throw new Error('Los avisos no están activos en este dispositivo')
  const { data: { session } } = await supabase.auth.getSession()
  if (!session) throw new Error('Sesión expirada, volvé a ingresar')
  const res = await fetch('/api/push/probar', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${session.access_token}`,
    },
    body: JSON.stringify({ endpoint: subscription.endpoint }),
  })
  if (!res.ok) {
    const json = await res.json().catch(() => null)
    throw new Error(json?.error ?? `Error del servidor (${res.status})`)
  }
}

/** Da de baja el push de este dispositivo (navegador y servidor). */
export async function disablePush(): Promise<void> {
  const subscription = await getPushSubscription()
  if (!subscription) return
  await pushApi({ endpoint: subscription.endpoint }, 'DELETE')
  await subscription.unsubscribe()
}

// ---------------------------------------------------------------
// Motor de permisos (migración 0012)
//
// No entra en fetchStudioData a propósito: solo lo necesita la pantalla de
// Configuración, y las políticas de la base lo reservan al admin.
// ---------------------------------------------------------------
export async function fetchPermissionMatrix(): Promise<PermissionMatrix> {
  const [keysRes, rolesRes, usersRes] = await Promise.all([
    supabase.from('permission_keys').select('*').order('grupo').order('orden'),
    supabase.from('role_permissions').select('role, clave'),
    supabase.from('user_permissions').select('*'),
  ])
  const firstError = keysRes.error || rolesRes.error || usersRes.error
  if (firstError) throw firstError

  const keys: PermissionKey[] = (keysRes.data ?? []).map((k) => ({
    clave: k.clave,
    etiqueta: k.etiqueta,
    ayuda: k.ayuda ?? '',
    grupo: k.grupo,
    orden: k.orden,
    tipo: k.tipo,
    legacyRoles: k.legacy_roles ?? [],
    modo: k.enforce_mode,
  }))

  const granted = new Set((rolesRes.data ?? []).map((r) => `${r.role}|${r.clave}`))

  const overrides: UserPermission[] = (usersRes.data ?? []).map((u) => ({
    userId: u.user_id,
    clave: u.clave,
    allow: u.allow,
    motivo: u.motivo ?? '',
    expiresAt: u.expires_at ?? null,
  }))

  return { keys, granted, overrides }
}

/** Tildar es insertar la fila; destildar es borrarla. */
export async function setRolePermission(
  role: string,
  clave: string,
  granted: boolean
): Promise<void> {
  if (granted) {
    const { error } = await supabase.from('role_permissions').insert({ role, clave })
    if (error && error.code !== '23505') throw error
  } else {
    const { error } = await supabase
      .from('role_permissions')
      .delete()
      .eq('role', role)
      .eq('clave', clave)
    if (error) throw error
  }
}

/** Excepción para una persona: allow true suma, false resta. */
export async function setUserPermission(
  userId: string,
  clave: string,
  allow: boolean,
  motivo: string
): Promise<void> {
  const { error } = await supabase
    .from('user_permissions')
    .upsert({ user_id: userId, clave, allow, motivo }, { onConflict: 'user_id,clave' })
  if (error) throw error
}

/** Saca la excepción: vuelve a mandar el rol. */
export async function clearUserPermission(userId: string, clave: string): Promise<void> {
  const { error } = await supabase
    .from('user_permissions')
    .delete()
    .eq('user_id', userId)
    .eq('clave', clave)
  if (error) throw error
}

// ---------------------------------------------------------------
// Excepciones por fecha (migración 0018)
//
// La fila existe solo cuando ese día se aparta de la norma. Volver a lo
// normal es borrarla.
// ---------------------------------------------------------------
export async function suspendClassDate(
  classId: string,
  date: string,
  reason: string
): Promise<void> {
  const { error } = await supabase
    .from('class_occurrences')
    .upsert(
      { class_id: classId, date, status: 'suspendida', reason: reason.trim() },
      { onConflict: 'class_id,date' }
    )
  if (error) throw error
}

/**
 * Reemplazo de profesora por un día. teacherId nulo quita el reemplazo.
 *
 * Manda SOLO su propia columna. Antes mandaba también status 'normal' y
 * reason, y como el upsert pisa cada columna que viaja en el cuerpo, poner
 * un reemplazo sobre una fecha suspendida la desuspendía en silencio —la
 * clase volvía a aceptar reservas sin que nadie se enterara— y le escribía
 * 'Reemplazo' encima del motivo que la alumna lee en el portal.
 *
 * Al crear la fila, status toma el default 'normal' de la tabla (0018); al
 * actualizarla, queda el que ya tenía. Para volver a dictar una fecha
 * suspendida está clearClassDate, que es explícito.
 */
export async function setClassDateTeacher(
  classId: string,
  date: string,
  teacherId: string | null
): Promise<void> {
  const { error } = await supabase
    .from('class_occurrences')
    .upsert(
      { class_id: classId, date, teacher_id: teacherId },
      { onConflict: 'class_id,date' }
    )
  if (error) throw error
}

// ---------------------------------------------------------------
// Feriados (migración 0093)
//
// La base hace todo: suspende cada clase del día, cancela las reservas y
// avisa. La pantalla sólo carga, quita y muestra.
// ---------------------------------------------------------------

/** El mensaje que escribió la base, o que falta la 0093 si la función no existe. */
function errorDeFeriado(error: { code?: string; message?: string }, sino: string): Error {
  if (error.code === 'PGRST202' || error.code === '42883') {
    return new Error('Para cargar feriados falta correr la migración 0093.')
  }
  return errorDeLaBase(error, sino)
}

/** null = la 0093 todavía no corrió (la tabla no existe). */
export async function fetchFeriados(): Promise<Feriado[] | null> {
  const { data, error } = await supabase.from('feriados').select('*').order('fecha')
  if (error?.code === '42P01' || error?.code === 'PGRST205') return null
  if (error) throw errorDeLaBase(error, 'No se pudieron leer los feriados')
  return (data ?? []).map((f) => ({ id: f.id, fecha: f.fecha, nombre: f.nombre ?? '' }))
}

export interface FeriadoCargado {
  fecha: string
  clases: number
  reservas: number
  yaEstaba: boolean
}

export async function cargarFeriados(
  desde: string,
  hasta: string | null,
  nombre: string
): Promise<FeriadoCargado[]> {
  const { data, error } = await supabase.rpc('cargar_feriados', {
    p_desde: desde,
    p_hasta: hasta || desde,
    p_nombre: nombre.trim(),
  })
  if (error) throw errorDeFeriado(error, 'No se pudo cerrar ese día')
  return ((data ?? []) as { fecha: string; clases: number; reservas: number; ya_estaba: boolean }[]).map(
    (r) => ({ fecha: r.fecha, clases: r.clases, reservas: r.reservas, yaEstaba: r.ya_estaba })
  )
}

/** Devuelve cuántas clases volvieron a la grilla. */
export async function quitarFeriado(fecha: string): Promise<number> {
  const { data, error } = await supabase.rpc('quitar_feriado', { p_fecha: fecha })
  if (error) throw errorDeFeriado(error, 'No se pudo quitar el feriado')
  return Number(data ?? 0)
}

/** Saca la excepción: ese día vuelve a ser una clase común. */
export async function clearClassDate(classId: string, date: string): Promise<void> {
  const { error } = await supabase
    .from('class_occurrences')
    .delete()
    .eq('class_id', classId)
    .eq('date', date)
  if (error) throw error
}
