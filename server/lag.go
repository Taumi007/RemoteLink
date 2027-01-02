//go:build !mini

package main

import "time"

// encPacket ist ein kodiertes Bild; n zählt die Bilder in der Reihenfolge, in der sie hineingingen.
type encPacket struct {
	data []byte
	key  bool
	n    int64
}

// encQueue sorgt dafür, dass ein Encoder nicht unbemerkt hinterherhinkt: Liegt einmal ein Paket zu viel
// bereit, käme sonst ab dann zu jedem Bild das vorherige heraus.
type encQueue struct {
	ready []encPacket
	got   int64 // zuletzt entnommenes Bild
	miss  int   // so oft nacheinander blieb das eigene Bild aus
}

const (
	encPatience = 30 * time.Millisecond // so lange auf das eigene Bild warten, wenn nur ältere kamen
	encGiveUp   = 5                     // danach gilt: Dieser Encoder hält immer Bilder zurück
)

// gather holt alles Fertige ab und wartet, bis das Bild mine dabei ist. next liefert ein Paket, falls eines
// bereitliegt; more wartet höchstens bis zur Frist auf das nächste.
func (q *encQueue) gather(mine int64, until time.Time, next func() (encPacket, error), more func(time.Time) (bool, error)) error {
	late := time.Now().Add(encPatience)
	if until.Before(late) {
		late = until
	}
	for {
		for {
			if _, err := more(time.Time{}); err != nil {
				return err
			}
			p, err := next()
			if err != nil {
				return err
			}
			if len(p.data) == 0 {
				break
			}
			q.ready = append(q.ready, p)
		}
		end := until
		if k := len(q.ready); k > 0 {
			if q.ready[k-1].n >= mine {
				q.miss = 0
				return nil
			}
			if q.miss >= encGiveUp {
				return nil
			}
			end = late
		}
		if ok, err := more(end); err != nil {
			return err
		} else if !ok {
			if len(q.ready) > 0 {
				q.miss++
			}
			return nil
		}
	}
}

func (q *encQueue) pop() ([]byte, bool) {
	if len(q.ready) == 0 {
		return nil, false
	}
	p := q.ready[0]
	q.ready = q.ready[1:]
	q.got = p.n
	return p.data, p.key
}
