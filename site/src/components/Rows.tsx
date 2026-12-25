/** Ruled rows, a name beside what it does: for lists of tools that don't need a card each. */
export default function Rows({ items }: { items: { title: string; body: string }[] }) {
  return (
    <dl className="rows">
      {items.map((it) => (
        <div key={it.title} className="row">
          <dt className="h3 h3-sm">{it.title}</dt>
          <dd className="body">{it.body}</dd>
        </div>
      ))}
    </dl>
  );
}
