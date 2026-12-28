// Traer una lista entera cuando la base la entrega de a pedazos.
//
// Supabase no devuelve más de 1000 filas por consulta (`max-rows`), y al
// pasarse no avisa: contesta 200 con las primeras mil. El 28/12 las
// reservas llegaron a ese número y las más viejas dejaron de verse —el
// historial, el "asistió" de la ficha, el reporte de Asistencias— sin un
// solo error en pantalla.

/** Lo que devuelve una consulta de Supabase, con lo que hace falta acá. */
interface Pagina<T, E> {
  data: T[] | null
  error: E | null
  /** El total de verdad: la consulta tiene que pedir `count: 'exact'`. */
  count: number | null
}

const POR_PAGINA = 1000

/**
 * Pide la primera página y, si quedó algo afuera, el resto en paralelo.
 *
 * La consulta que recibe tiene que:
 *  - pedir `{ count: 'exact' }`, que es la única forma de saber que hubo
 *    corte;
 *  - traer el `id` y terminar ordenando por él. Con sólo la fecha, el
 *    orden entre las del mismo día no está definido y puede cambiar de una
 *    página a la otra: una fila saldría dos veces y otra ninguna.
 *
 * Si falla una página devuelve lo que llegó JUNTO con el error, para que
 * quien llama decida: un reporte corta, la carga general se queda con lo
 * que haya y marca la colección.
 */
export async function traerTodo<T extends { id: string }, E>(
  pagina: (desde: number, hasta: number) => PromiseLike<Pagina<T, E>>
): Promise<{ data: T[] | null; error: E | null }> {
  const primera = await pagina(0, POR_PAGINA - 1)
  const filas = primera.data ?? []
  const total = primera.count ?? filas.length
  if (primera.error || filas.length === 0 || filas.length >= total) {
    return { data: primera.data, error: primera.error }
  }

  // El paso es lo que vino y no lo que se pidió: si el tope del proyecto
  // fuera más bajo que el nuestro, avanzar de a mil saltearía filas.
  const paso = filas.length
  const desdes: number[] = []
  for (let desde = paso; desde < total; desde += paso) desdes.push(desde)
  const resto = await Promise.all(desdes.map((desde) => pagina(desde, desde + paso - 1)))

  // Por id: si alguien reserva justo entre dos páginas, todo se corre un
  // lugar y la última de una vuelve a salir primera en la otra.
  const porId = new Map(filas.map((f) => [f.id, f]))
  for (const p of resto) for (const f of p.data ?? []) if (!porId.has(f.id)) porId.set(f.id, f)

  return { data: [...porId.values()], error: resto.find((p) => p.error)?.error ?? null }
}
