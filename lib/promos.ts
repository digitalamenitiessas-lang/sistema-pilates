import type { ClassSession, FixedSlot, Reservation } from './types'
import { DIAS } from './utils'

// ---------------------------------------------------------------
// Las promos con horarios (0098)
//
// Lo que hace cumplir la base vive en la base: `reserva_en_la_promo`,
// `fijo_en_la_promo` y `cobrar_cuota`. Acá está sólo lo que la pantalla
// necesita para decirlo antes —cómo se leen los horarios y qué va a
// rechazar el cobro—, para no prometer algo que la base después niega.
// ---------------------------------------------------------------

/** "a, b y c" */
function enumerar(xs: string[]): string {
  if (xs.length <= 1) return xs.join('')
  return `${xs.slice(0, -1).join(', ')} y ${xs[xs.length - 1]}`
}

/** "07:00" → "7:00": así se lee en el cartel. */
function hora(t: string): string {
  return t.slice(0, 5).replace(/^0(\d)/, '$1')
}

/** "los lunes", "los sábados": el plural sólo cambia en los que terminan en o. */
function losDias(d: number): string {
  const n = (DIAS[d] ?? '').toLowerCase()
  return n.endsWith('o') ? `${n}s` : n
}

/**
 * Los horarios de una promo como se los dice en voz alta: los días con
 * los mismos horarios van juntos.
 *
 *   "lunes y miércoles a las 7:00, 10:00, 12:00, 16:00 y 20:00 ·
 *    martes y jueves a las 7:00, 8:00, …"
 *
 * Una clase que ya no está en la grilla no se nombra: la promo la sigue
 * teniendo, pero no hay a qué ir.
 */
export function textoDeClases(ids: readonly string[], clases: readonly ClassSession[]): string {
  const porDia = new Map<number, string[]>()
  for (const c of clases) {
    if (!ids.includes(c.id) || c.kind !== 'regular') continue
    const horas = porDia.get(c.dayOfWeek) ?? []
    if (!horas.includes(c.time)) horas.push(c.time)
    porDia.set(c.dayOfWeek, horas)
  }
  const grupos: Array<{ dias: number[]; horas: string[] }> = []
  for (const dia of [...porDia.keys()].sort((a, b) => a - b)) {
    const horas = (porDia.get(dia) ?? []).sort()
    const igual = grupos.find((g) => g.horas.join() === horas.join())
    if (igual) igual.dias.push(dia)
    else grupos.push({ dias: [dia], horas })
  }
  return grupos
    .map(
      (g) =>
        `${enumerar(g.dias.map((d) => (DIAS[d] ?? '').toLowerCase()))} a las ${enumerar(g.horas.map(hora))}`
    )
    .join(' · ')
}

/** Si la promo se puede usar cobrando con ese medio. Sin medio elegido, no se descarta. */
export function valeConMedio(p: { medios?: readonly string[] }, medio: string | null): boolean {
  return !medio || !p.medios || p.medios.length === 0 || p.medios.includes(medio)
}

/**
 * Lo que `cobrar_cuota` va a rechazar al cobrar una cuota con una promo
 * con horarios: reservas por delante que paga ese período, y horarios
 * fijos activos, en clases que la promo no incluye. Es la cuenta de
 * `fuera_de_la_promo` (0098) con los datos que la pantalla ya tiene.
 *
 * Es un aviso, no la regla: la que decide es la base. En una renovación
 * el período todavía no existe, así que sólo se pueden mirar los fijos —
 * que es lo mismo que mira la base, porque antes de cobrar no hay
 * reservas de un período que no existe.
 */
export function fueraDeLaPromo(args: {
  clases: readonly string[]
  studentId: string
  membershipId: string | null
  reservas: readonly Reservation[]
  turnos: readonly FixedSlot[]
  hoy: string
  ahora: string
}): string[] {
  const { clases, studentId, membershipId, reservas, turnos, hoy, ahora } = args
  if (clases.length === 0) return []
  const fuera: string[] = []
  if (membershipId) {
    for (const r of reservas) {
      if (r.studentId !== studentId || r.membershipId !== membershipId) continue
      if (r.status !== 'confirmada' || clases.includes(r.classId)) continue
      if (r.date < hoy || (r.date === hoy && r.time.slice(0, 5) <= ahora)) continue
      fuera.push(`${r.className} del ${r.date.slice(8, 10)}/${r.date.slice(5, 7)} a las ${r.time.slice(0, 5)}`)
    }
  }
  for (const t of turnos) {
    if (t.studentId !== studentId || t.estado !== 'activo' || clases.includes(t.classId)) continue
    fuera.push(`el horario fijo de los ${losDias(t.dayOfWeek)} a las ${t.time.slice(0, 5)}`)
  }
  return fuera
}
