import '@/pages/Expressions.css'

/**
 * The Expressions reference page. It answers the reported question directly:
 * the syntax is the bare name, and every number field in a feature editor
 * reads the expressions defined above that feature in the list.
 */
export default function Expressions() {
  return (
    <div className="expressions-page">
      <div className="expressions-content">
        <h1>Expressions</h1>
        <p>
          An expression is a named value or formula in the part's feature list.
          Add one with <strong>Add Expression</strong>, name it, and write its
          value or formula in the Expression box. Every later number field can
          then use the name.
        </p>

        <h2>Syntax</h2>
        <p>
          Write the bare name inside any ordinary math expression. There is no
          prefix and no braces.
        </p>
        <pre className="expressions-example">{`width
width * 2
width / 2 + 5
sqrt(width)`}</pre>
        <p>
          The field shows the value it evaluates to (<code>= 40</code>) while the
          document keeps the expression itself, so editing the expression updates
          every field that names it on the next solve.
        </p>

        <h2>Extrude example</h2>
        <ol className="expressions-steps">
          <li>Add Expression, name it <code>width</code>, and set its Expression to <code>40</code>.</li>
          <li>Add an Extrude below it and type <code>width</code> into Distance. The field reads <code>= 40</code>.</li>
          <li>Change the expression to <code>25</code>. The extrude becomes 25 tall.</li>
        </ol>

        <h2>Which names a field can use</h2>
        <p>
          Only the names defined <em>above</em> the feature in the list. A name
          defined below it is refused as "defined below this feature"; move
          that expression up to use it. An expression's own Expression box reads
          the names above it, never itself.
        </p>
        <p>
          A named sketch dimension is an expression too. Set its name in the
          dimension value dialog, and every feature after that sketch can use the
          name: a driving dimension publishes its value, a driven dimension its
          measured value. Other dimensions of the same sketch can use the name
          of a driving dimension too, in any order. The name of a driven one is
          not usable there, because its value exists only after the solve.
        </p>

        <h2>Names that do not work</h2>
        <ul className="expressions-mistakes">
          <li><code>#var</code> is not math: the field asks for a bare name.</li>
          <li><code>{'{var}'}</code> is a math object, not a number.</li>
          <li><code>$var</code> is a different name (a <code>$</code> may start a name), so it reads as unknown unless you defined exactly that.</li>
        </ul>
        <p>
          A refused field says which name it did not find and lists the ones it
          can use.
        </p>
      </div>
    </div>
  )
}
