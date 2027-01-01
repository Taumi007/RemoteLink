package main

// padHub reicht Controller der App an Windows weiter. Der Zustand entspricht XINPUT_GAMEPAD, aber mit
// Zahlen in Netzreihenfolge: Tasten (2), Trigger links/rechts (1+1), Sticks LX LY RX RY (je 2).
type padHub interface {
	set(n int, state []byte) error
	remove(n int)
	close()
}
