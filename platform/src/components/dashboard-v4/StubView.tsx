'use client'

interface StubCard {
  title: string
  lines?: number
  tall?: boolean
}

export default function StubView({
  eyebrow,
  title,
  description,
  cards,
}: {
  eyebrow: string
  title: string
  description: string
  cards: StubCard[]
}) {
  return (
    <>
      <div className="pf-v4__section-head">
        <div>
          <div className="pf-v4__eyebrow">{eyebrow}</div>
          <h2>{title}</h2>
          <p>{description}</p>
        </div>
        <span className="pf-v4__soon">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.4} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
          </svg>
          Ready to build out
        </span>
      </div>

      <div className="pf-v4__grid pf-v4__grid--stubs">
        {cards.map((card) => (
          <div className="pf-card" key={card.title}>
            <div className="pf-card__head">
              <div className="pf-card__title">{card.title}</div>
            </div>
            <div className="pf-v4__placeholder">
              {card.tall && <div className="pf-v4__skeleton tall" />}
              {Array.from({ length: card.lines ?? 3 }).map((_, i) => (
                <div key={i} className={`pf-v4__skeleton ${i === 0 ? 'w90' : i % 2 ? 'w70' : 'w50'}`} />
              ))}
            </div>
          </div>
        ))}
      </div>
    </>
  )
}
