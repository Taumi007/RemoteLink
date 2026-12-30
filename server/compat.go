//go:build !go1.21

package main

// Go 1.20 ist die letzte Version für Windows 7 und kennt min/max noch nicht.

func min(a, b int) int {
	if a < b {
		return a
	}
	return b
}

func max(a, b int) int {
	if a > b {
		return a
	}
	return b
}
