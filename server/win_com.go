//go:build windows

package main

// Kleine Helfer für COM-Schnittstellen von Windows (Video, Ton).

import (
	"fmt"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

func guid(s string) *windows.GUID {
	g, err := windows.GUIDFromString("{" + s + "}")
	if err != nil {
		panic(err)
	}
	return &g
}

type com uintptr

// uintptrescapes: Zeiger in den Argumenten liegen sonst auf dem Stapel, und der kann umziehen, bevor Windows sie liest.
//
//go:uintptrescapes
func (c com) call(i int, a ...uintptr) (uintptr, uint32) {
	vt := *(*uintptr)(unsafe.Pointer(uintptr(c)))
	fn := *(*uintptr)(unsafe.Pointer(vt + uintptr(i)*unsafe.Sizeof(uintptr(0))))
	r, _, _ := syscall.SyscallN(fn, append([]uintptr{uintptr(c)}, a...)...)
	return r, uint32(r)
}
func bad(hr uint32) bool { return hr&0x80000000 != 0 }

//go:uintptrescapes
func (c com) try(what string, i int, a ...uintptr) error {
	if _, hr := c.call(i, a...); bad(hr) {
		return fmt.Errorf("%s: 0x%08X", what, hr)
	}
	return nil
}
func (c *com) release() {
	if *c != 0 {
		c.call(2)
		*c = 0
	}
}
func (c com) query(iid *windows.GUID) (out com) {
	c.call(0, uintptr(unsafe.Pointer(iid)), uintptr(unsafe.Pointer(&out)))
	return
}
