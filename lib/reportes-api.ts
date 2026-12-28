// Consultas de los reportes.
//
// Todas por rango de fechas y contra la base, nunca filtrando en memoria
// el paquete del estudio: un reporte tiene que poder mirar años de
// historia sin traérsela entera al navegador.
//
// Cada consulta hereda las políticas de siempre, así que un rol sin ver
// información financiera recibe cero filas de los reportes de plata. La
// pantalla distingue eso de "no hubo movimientos".
import { supabase } from './supabase'
import { traerTodo } from './paginado'
import { fetchVentas } from './inventario-api'

export interface Rango {
  desde: string
  hasta: string
}

/**
 * El cliente de Supabase tipa las relaciones como array o como objeto
 * según cómo infiera la unicidad. Esto devuelve el nombre en los dos
 * casos, sin repetir el mismo casteo en cada consulta.
 */
function nombreDe(rel: unknown): string {
  if (!rel) return ''
  const uno = Array.isArray(rel) ? rel[0] : rel
  return (uno as { name?: string } | undefined)?.name ?? ''
}


// ---------------------------------------------------------------
// Financieros
// ---------------------------------------------------------------
export interface FilaCobro {
  fecha: string
  alumna: string
  concepto: string
  medio: string
  cuenta: string
  comprobante: string
  monto: number
}

/**
 * Lo que entró, por fecha de cobro. Filtra por 'pagado', así que una cuota
 * de renovación (0041) aparece acá cuando se cobró y no antes: cobrada es
 * plata como cualquier otra, sin cobrar no entró a la caja ni es deuda.
 */
export async function reporteCobros(r: Rango): Promise<FilaCobro[]> {
  const { data, error } = await traerTodo((desde, hasta) =>
    supabase
      .from('payments')
      .select(
        'id, paid_date, concept, amount, method, receipt_number, students(name), accounts(name), payment_methods(name)',
        { count: 'exact' }
      )
      .eq('status', 'pagado')
      .gte('paid_date', r.desde)
      .lte('paid_date', r.hasta)
      .order('paid_date', { ascending: false })
      .order('id')
      .range(desde, hasta)
  )
  if (error) throw error
  return (data ?? []).map((p) => ({
    fecha: p.paid_date,
    alumna: nombreDe(p.students) || '—',
    concepto: p.concept || 'Cobro',
    // El NOMBRE del medio y no su código. Hasta acá esta columna mostraba
    // `payments.method` crudo, y con los cuatro de siempre no se notaba
    // porque sus códigos se leen igual que sus nombres ("efectivo",
    // "transferencia"). Desde la 0074 el estudio crea los suyos, y ahí el
    // código es un slug: "Débito Macro" se guarda `debito_macro` y el
    // reporte lo mostraba así. Si el medio ya no está en el catálogo queda
    // el código, que es feo pero cierto.
    medio: nombreDe(p.payment_methods) || p.method || '',
    cuenta: nombreDe(p.accounts) || '',
    comprobante: p.receipt_number ? String(p.receipt_number).padStart(6, '0') : '',
    monto: Number(p.amount),
  }))
}

export interface FilaDeuda {
  alumna: string
  concepto: string
  vencimiento: string
  diasVencida: number
  monto: number
}

/**
 * Lo que falta cobrar, con la antigüedad de cada deuda.
 *
 * Las ofertas de renovación sin tomar (0041) no son deuda y quedan afuera:
 * cobran un período que todavía no existe, así que sumarlas era inventar
 * plata a cobrar y, peor, ponerle días de atraso a alguien que no debe
 * nada. Es el mismo criterio que `esOferta()` de lib/api.ts, dicho en SQL
 * porque este reporte no pasa por el paquete del estudio.
 *
 * El filtro va en la base y no en memoria, y el reintento es por la
 * migración: si la columna todavía no existe, PostgREST rechaza la
 * consulta entera. Sin columna no hay ofertas que excluir, así que la
 * segunda vuelta es exactamente el reporte de siempre.
 */
export async function reporteDeudas(hasta: string): Promise<FilaDeuda[]> {
  const traer = (sinOfertas: boolean) => {
    const q = supabase
      .from('payments')
      .select('due_date, concept, amount, students(name)')
      .eq('status', 'pendiente')
      .lte('due_date', hasta)
    return (sinOfertas ? q.is('renueva_membresia_id', null) : q).order('due_date')
  }

  const primera = await traer(true)
  const res =
    primera.error && /renueva_membresia_id/.test(primera.error.message)
      ? await traer(false)
      : primera
  const { data, error } = res
  if (error) throw error
  const hoy = new Date(hasta + 'T12:00:00').getTime()
  return (data ?? []).map((p) => ({
    alumna: nombreDe(p.students) || '—',
    concepto: p.concept || 'Cuota',
    vencimiento: p.due_date,
    diasVencida: Math.max(
      0,
      Math.round((hoy - new Date(p.due_date + 'T12:00:00').getTime()) / 86400000)
    ),
    monto: Number(p.amount),
  }))
}

export interface FilaEgreso {
  fecha: string
  categoria: string
  detalle: string
  proveedor: string
  comprobante: string
  cuenta: string
  monto: number
}

export async function reporteEgresos(r: Rango): Promise<FilaEgreso[]> {
  const { data, error } = await supabase
    .from('expenses')
    .select('paid_date, fecha, detail, amount, supplier, doc_type, doc_number, expense_categories(name), accounts(name)')
    .eq('status', 'pagado')
    .gte('paid_date', r.desde)
    .lte('paid_date', r.hasta)
    .order('paid_date', { ascending: false })
  if (error) throw error
  return (data ?? []).map((g) => ({
    fecha: g.paid_date ?? g.fecha,
    categoria: nombreDe(g.expense_categories) || 'Sin categoría',
    detalle: g.detail ?? '',
    proveedor: g.supplier ?? '',
    comprobante: [g.doc_type, g.doc_number].filter((x) => x && x !== 'sin comprobante').join(' '),
    cuenta: nombreDe(g.accounts) || '',
    monto: Number(g.amount),
  }))
}

export interface FilaResultado {
  mes: string
  ingresos: number
  egresos: number
  neto: number
}

export async function reporteResultado(r: Rango): Promise<FilaResultado[]> {
  const { data, error } = await supabase
    .from('resultado_mensual')
    .select('*')
    .gte('mes', r.desde.slice(0, 7))
    .lte('mes', r.hasta.slice(0, 7))
    .order('mes', { ascending: false })
  if (error) throw error
  return (data ?? []).map((m) => ({
    mes: m.mes,
    ingresos: Number(m.ingresos),
    egresos: Number(m.egresos_pagados),
    neto: Number(m.neto),
  }))
}

export interface FilaMedio {
  medio: string
  cantidad: number
  monto: number
}

export async function reportePorMedio(r: Rango): Promise<FilaMedio[]> {
  const { data, error } = await supabase
    .from('cobros_por_medio')
    .select('*')
    .gte('dia', r.desde)
    .lte('dia', r.hasta)
  if (error) throw error
  const acum = new Map<string, FilaMedio>()
  for (const f of data ?? []) {
    const k = f.medio_nombre as string
    const prev = acum.get(k) ?? { medio: k, cantidad: 0, monto: 0 }
    prev.cantidad += Number(f.cantidad)
    prev.monto += Number(f.monto)
    acum.set(k, prev)
  }
  return [...acum.values()].sort((a, b) => b.monto - a.monto)
}

export interface FilaVentaProducto {
  fecha: string
  numero: number
  producto: string
  /** El dato que se escribió al vender: aroma, código… (el nombre lo pone cada producto) */
  aroma: string
  /** La letra de la etiqueta, si el precio salió de ahí (0092) */
  letra: string
  cantidad: number
  medio: string
  cliente: string
  /** El % que se le hizo a quien compró (0100); 0 = sin descuento */
  descuento: number
  cobrado: number
  estudio: number
  proveedorMonto: number
  proveedor: string
  /** Sobre qué se calculó la parte del estudio: "70% de $15.600 en efectivo" o "70% de lo cobrado" */
  base: string
  estado: string
  anulada: boolean
}

const ESTADO_VENTA: Record<string, string> = {
  a_rendir: 'A rendir',
  rendida: 'Rendida',
  anulada: 'Anulada',
  sin_parte: 'Todo del estudio',
}

/**
 * Las ventas de productos en consignación (0090), con el reparto. Van
 * aparte de "Cobros" porque no son cobros a clientes: la mitad larga de
 * esa plata es del proveedor. Las anuladas se listan (con su estado) pero
 * no suman al pie. Si la 0090 no corrió, tira el aviso en vez de un
 * reporte vacío que parecería "no hubo ventas".
 */
export async function reporteVentasProductos(r: Rango): Promise<FilaVentaProducto[]> {
  const ventas = await fetchVentas(r)
  return ventas.map((v) => ({
    fecha: v.paidDate,
    numero: v.numero,
    producto: v.productoNombre,
    aroma: v.aroma,
    letra: v.letra ?? '',
    cantidad: v.cantidad,
    medio: v.medio,
    cliente: v.compradorNombre,
    descuento: v.descuentoPct,
    cobrado: v.monto,
    estudio: v.parteEstudio,
    proveedorMonto: v.parteProveedor,
    proveedor: v.proveedorNombre,
    base:
      v.comisionSobre === 'efectivo'
        ? `${Math.round((100 - v.pctEstudio) * 100) / 100}% de $${Math.round(v.precioBase).toLocaleString('es-AR')} en efectivo${
            v.cantidad > 1 ? ` ×${v.cantidad}` : ''
          }`
        : `${Math.round((100 - v.pctEstudio) * 100) / 100}% ${v.descuentoPct > 0 ? 'del precio sin descuento' : 'de lo cobrado'}`,
    estado: ESTADO_VENTA[v.estado] ?? v.estado,
    anulada: v.status === 'anulado',
  }))
}

// ---------------------------------------------------------------
// Comerciales
// ---------------------------------------------------------------
export interface FilaAlta {
  fecha: string
  alumna: string
  email: string
  telefono: string
}

export async function reporteAltas(r: Rango): Promise<FilaAlta[]> {
  const { data, error } = await supabase
    .from('students')
    .select('name, email, phone, join_date')
    .gte('join_date', r.desde)
    .lte('join_date', r.hasta)
    .order('join_date', { ascending: false })
  if (error) throw error
  return (data ?? []).map((s) => ({
    fecha: s.join_date,
    alumna: s.name,
    email: s.email ?? '',
    telefono: s.phone ?? '',
  }))
}

export interface FilaMembresia {
  alumna: string
  plan: string
  desde: string
  hasta: string
  usadas: number
  total: number
  estado: string
}

export interface FilaCancelacion {
  fecha: string
  alumna: string
  plan: string
  desde: string
  hasta: string
  usadas: number
  total: number
  motivo: string
}

/**
 * Las membresías que se cancelaron, con su motivo.
 *
 * Lo pidió el estudio el 18/09: "en reportes, que creo debería ver todo lo
 * que pasa, no me sale por ejemplo eso, que se canceló la membresía y el
 * motivo". Los 13 reportes que había eran de plata y de ocupación:
 * ninguno contaba la vida de una membresía.
 *
 * El período del filtro se aplica sobre CUÁNDO SE CANCELÓ (`updated_at`),
 * no sobre las fechas del plan: la pregunta es "qué se canceló este mes".
 * Las canceladas antes de la 0070 no tienen esa fecha —la función no la
 * sellaba—, así que se cuelan sólo si se piden sin filtro y se muestran
 * como lo que son: sin fecha y sin motivo registrado.
 */
export async function reporteCancelaciones(r: Rango): Promise<FilaCancelacion[]> {
  const { data, error } = await supabase
    .from('memberships')
    .select(
      'start_date, end_date, classes_used, classes_total, updated_at, cancel_motivo, students(name), plans(name)'
    )
    .eq('status', 'cancelada')
    .order('updated_at', { ascending: false, nullsFirst: false })
  // Sin la 0070 la columna no existe: el reporte abre vacío en vez de
  // tumbar la pantalla.
  if (error?.code === '42703') return []
  if (error) throw error

  return (data ?? [])
    .map((m) => ({
      fecha: m.updated_at ? String(m.updated_at).slice(0, 10) : '',
      alumna: nombreDe(m.students) || '—',
      plan: nombreDe(m.plans) || '—',
      desde: m.start_date,
      hasta: m.end_date,
      usadas: m.classes_used,
      total: m.classes_total,
      motivo: m.cancel_motivo || 'sin motivo registrado',
    }))
    // El filtro se hace acá y no en la consulta para no perder las que no
    // tienen fecha: son las de antes de la 0070 y el estudio tiene que
    // poder verlas.
    .filter((f) => !f.fecha || (f.fecha >= r.desde && f.fecha <= r.hasta))
}

/** Membresías que vencen en el período: para renovar y para recuperar. */
export async function reporteMembresias(r: Rango): Promise<FilaMembresia[]> {
  const { data, error } = await supabase
    .from('memberships')
    .select('start_date, end_date, classes_used, classes_total, status, students(name), plans(name)')
    .gte('end_date', r.desde)
    .lte('end_date', r.hasta)
    .order('end_date', { ascending: false })
  if (error) throw error
  const hoy = new Date().toLocaleDateString('en-CA', {
    timeZone: 'America/Argentina/Buenos_Aires',
  })
  return (data ?? []).map((m) => ({
    alumna: nombreDe(m.students) || '—',
    plan: nombreDe(m.plans) || '—',
    desde: m.start_date,
    hasta: m.end_date,
    usadas: m.classes_used,
    total: m.classes_total,
    // El mismo orden que deriveMembershipStatus en lib/api.ts, y con la
    // rama 'futura' que le faltaba: desde el encolado de la 0036 una
    // membresía pagada puede tener un end_date lejano y todavía no haber
    // empezado. Sin esa rama, el listado con el que el estudio llama para
    // renovar mostraba dos filas "vigentes" de la misma persona. Acá se
    // deriva de nuevo —y no con la función de api.ts— porque el reporte lee
    // las filas de la base sin el paquete del estudio, así que no tiene a
    // mano la ventana de aviso y tampoco distingue "por vencer": para
    // llamar y renovar, eso es vigente.
    // 'cancelada' va primero y junto con 'suspendida' (0069/0070). Sin
    // esta rama una cancelada caía en la lógica de fechas y salía
    // **'vigente'**: el estudio la iba a llamar para renovar un período
    // que se canceló. Lo encontró Matías el 18/09 mirando este reporte
    // justo después de cancelar uno.
    estado:
      m.status === 'cancelada'
        ? 'cancelada'
        : m.status === 'suspendida'
          ? 'suspendida'
          : m.end_date < hoy
            ? 'vencida'
            : m.start_date > hoy
              ? 'futura'
              : 'vigente',
  }))
}

// ---------------------------------------------------------------
// Operativos
// ---------------------------------------------------------------
export interface FilaAsistencia {
  fecha: string
  clase: string
  profesora: string
  alumna: string
  estado: string
}

export async function reporteAsistencias(r: Rango): Promise<FilaAsistencia[]> {
  const { data, error } = await traerTodo((desde, hasta) =>
    supabase
      .from('reservations')
      .select('id, date, status, students(name), class_sessions(title, teachers(name))', { count: 'exact' })
      .gte('date', r.desde)
      .lte('date', r.hasta)
      .order('date', { ascending: false })
      .order('id')
      .range(desde, hasta)
  )
  if (error) throw error
  return (data ?? []).map((x) => {
    const rel = x.class_sessions
    const clase = (Array.isArray(rel) ? rel[0] : rel) as
      | { title?: string; teachers?: unknown }
      | undefined
    return {
      fecha: x.date,
      clase: clase?.title ?? '—',
      profesora: nombreDe(clase?.teachers) || '—',
      alumna: nombreDe(x.students) || '—',
      estado: x.status,
    }
  })
}

/**
 * La ocupación, contada bien (0051).
 *
 * El divisor es **cupo × veces que se dictó**, no el cupo de una sesión:
 * una clase de 8 lugares dictada cuatro veces en el mes ofreció 32
 * lugares, no 8. La versión de abajo dividía por 8 y devolvía 400%.
 *
 * Y la cuenta vive en la base porque necesita generar las fechas en las
 * que cada clase se dictó —la grilla es semanal, no hay una fila por
 * fecha— y descontar las suspendidas. Eso no se puede filtrar en memoria
 * sobre el paquete del estudio.
 */
export interface FilaOcupacionPorCorte {
  etiqueta: string
  sesiones: number
  lugares: number
  reservas: number
  asistencias: number
  ausencias: number
  ocupacion: number
}

export type CorteOcupacion = 'mes' | 'dia' | 'franja' | 'clase' | 'profesora'

export async function reporteOcupacionPor(
  r: Rango,
  corte: CorteOcupacion
): Promise<FilaOcupacionPorCorte[]> {
  const { data, error } = await supabase.rpc('reporte_ocupacion', {
    p_desde: r.desde,
    p_hasta: r.hasta,
    p_corte: corte,
  })

  // PGRST202 = la 0051 no corrió. Se dice cuál falta en vez de dejar el
  // error crudo, que habla de una firma que nadie escribió a mano.
  if (error?.code === 'PGRST202') {
    throw new Error('Para este reporte falta correr la migración 0051.')
  }
  if (error) throw error

  return (data ?? []).map((f: Record<string, unknown>) => ({
    etiqueta: String(f.etiqueta ?? '—'),
    sesiones: Number(f.sesiones ?? 0),
    lugares: Number(f.lugares ?? 0),
    reservas: Number(f.reservas ?? 0),
    asistencias: Number(f.asistencias ?? 0),
    ausencias: Number(f.ausencias ?? 0),
    ocupacion: Number(f.ocupacion ?? 0),
  }))
}

export interface FilaOcupacion {
  clase: string
  profesora: string
  cupo: number
  reservas: number
  asistencias: number
  ausencias: number
  ocupacion: number
}

/**
 * @deprecated Lo reemplaza `reporteOcupacionPor` (0051). Este divide las
 * reservas de todo el rango por el cupo de UNA sesión, así que pasa del
 * 100% en cuanto el rango es de más de una semana. Se deja porque la
 * pantalla lo sigue ofreciendo hasta que la 0051 esté corrida en
 * producción; el día que lo esté, se borra.
 */
export async function reporteOcupacion(r: Rango): Promise<FilaOcupacion[]> {
  const [reservas, clases] = await Promise.all([
    supabase
      .from('reservations')
      .select('class_id, status')
      .gte('date', r.desde)
      .lte('date', r.hasta),
    supabase
      .from('class_sessions')
      .select('id, title, capacity, teachers(name)')
      .eq('active', true),
  ])
  if (reservas.error) throw reservas.error
  if (clases.error) throw clases.error

  const porClase = new Map<string, { reservas: number; asistencias: number; ausencias: number }>()
  for (const x of reservas.data ?? []) {
    const p = porClase.get(x.class_id) ?? { reservas: 0, asistencias: 0, ausencias: 0 }
    if (x.status !== 'cancelada') p.reservas += 1
    if (x.status === 'asistió') p.asistencias += 1
    if (x.status === 'ausente') p.ausencias += 1
    porClase.set(x.class_id, p)
  }

  return (clases.data ?? [])
    .map((c) => {
      const p = porClase.get(c.id) ?? { reservas: 0, asistencias: 0, ausencias: 0 }
      return {
        clase: c.title,
        profesora: nombreDe(c.teachers) || '—',
        cupo: c.capacity,
        reservas: p.reservas,
        asistencias: p.asistencias,
        ausencias: p.ausencias,
        // Sobre el cupo de la clase, no sobre el total de reservas: es lo
        // que dice si conviene abrir otro horario o cerrar este.
        ocupacion: c.capacity ? Math.round((p.reservas / c.capacity) * 100) : 0,
      }
    })
    .sort((a, b) => b.reservas - a.reservas)
}
