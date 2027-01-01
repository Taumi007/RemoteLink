//go:build windows && !mini

package main

// Bildschirmaufnahme über die Grafikkarte (Desktop Duplication): viel schneller als BitBlt, das auf den
// Fensterverwalter wartet. Klappt sie nicht, springt BitBlt ein.

import (
	"fmt"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	pCreateFactory = windows.NewLazySystemDLL("dxgi.dll").NewProc("CreateDXGIFactory1")
	pCreateDevice  = windows.NewLazySystemDLL("d3d11.dll").NewProc("D3D11CreateDevice")
	iidFactory1    = guid("770AAE78-F26F-4DBA-A829-253C83D1B387")
	iidOutput1     = guid("00CDDEA8-939B-4B83-A340-A685226666CC")
	iidTexture2D   = guid("6F15AAF2-D208-4E89-9AB4-489535D34F9C")
)

type duplicator struct {
	dev, ctx, dup, tex com
	w, h               int
	mon                string
	filled             bool
	wait               time.Time // vorher nicht wieder versuchen
	fails              int
}

type texDesc struct{ W, H, Mips, Array, Format, Samples, Quality, Usage, Bind, CPU, Misc uint32 }

func (d *duplicator) close() {
	d.dup.release()
	d.tex.release()
	d.ctx.release()
	d.dev.release()
	d.filled = false
}

func (d *duplicator) open(a Monitor) error {
	ad, out, err := findOutput(a.ID)
	if err != nil {
		return err
	}
	defer ad.release()
	defer out.release()
	return d.dupe(ad, out, a)
}

// findOutput sucht die Grafikkarte, an der der Monitor hängt.
func findOutput(id string) (com, com, error) {
	var fac com
	if r, _, _ := pCreateFactory.Call(uintptr(unsafe.Pointer(iidFactory1)), uintptr(unsafe.Pointer(&fac))); fac == 0 {
		return 0, 0, fmt.Errorf("DXGI: 0x%08X", uint32(r))
	}
	defer fac.release()
	for i := 0; i < 16; i++ {
		var ad com
		if fac.call(12, uintptr(i), uintptr(unsafe.Pointer(&ad))); ad == 0 {
			break
		}
		for k := 0; k < 16; k++ {
			var out com
			if ad.call(7, uintptr(k), uintptr(unsafe.Pointer(&out))); out == 0 {
				break
			}
			var desc struct {
				name     [32]uint16
				r        winRect
				attached int32
				rotation uint32
				mon      uintptr
			}
			out.call(7, uintptr(unsafe.Pointer(&desc)))
			if windows.UTF16ToString(desc.name[:]) != id || desc.rotation > 1 {
				out.release()
				continue
			}
			return ad, out, nil
		}
		ad.release()
	}
	return 0, 0, fmt.Errorf("Monitor nicht über DXGI erreichbar (gedreht?)")
}

func (d *duplicator) dupe(ad, out com, a Monitor) error {
	if r, _, _ := pCreateDevice.Call(uintptr(ad), 0, 0, 0x20, 0, 0, 7, uintptr(unsafe.Pointer(&d.dev)), 0, uintptr(unsafe.Pointer(&d.ctx))); d.dev == 0 || d.ctx == 0 {
		d.close()
		return fmt.Errorf("D3D11: 0x%08X", uint32(r))
	}
	o1 := out.query(iidOutput1)
	defer o1.release()
	if o1 == 0 {
		d.close()
		return fmt.Errorf("DXGI zu alt")
	}
	if err := o1.try("DuplicateOutput", 22, uintptr(d.dev), uintptr(unsafe.Pointer(&d.dup))); err != nil {
		d.close()
		return err
	}
	desc := texDesc{W: uint32(a.W), H: uint32(a.H), Mips: 1, Array: 1, Format: 87, Samples: 1, Usage: 3, CPU: 0x20000}
	if err := d.dev.try("Textur", 5, uintptr(unsafe.Pointer(&desc)), 0, uintptr(unsafe.Pointer(&d.tex))); err != nil {
		d.close()
		return err
	}
	d.mon, d.w, d.h, d.filled = a.ID, a.W, a.H, false
	return nil
}

// grab schreibt das aktuelle Bild nach pix (Breite × Höhe × 4). false: BitBlt soll übernehmen.
func (d *duplicator) grab(a Monitor, pix []byte) bool {
	if a.ID == "" || pCreateFactory.Find() != nil || pCreateDevice.Find() != nil {
		return false
	}
	if d.dup != 0 && (d.mon != a.ID || d.w != a.W || d.h != a.H) {
		d.close()
	}
	if d.dup == 0 {
		if time.Now().Before(d.wait) {
			return false
		}
		if err := d.open(a); err != nil {
			d.failed()
			return false
		}
	}
	for try := 0; ; try++ {
		var info struct {
			present, mouse int64
			frames         uint32
			_              [28]byte
		}
		var res com
		t := uintptr(0)
		if !d.filled {
			t = 100
		}
		_, hr := d.dup.call(8, t, uintptr(unsafe.Pointer(&info)), uintptr(unsafe.Pointer(&res)))
		if hr == 0x887A0027 { // seit dem letzten Mal nichts Neues
			if d.filled {
				return true
			}
			d.failed()
			return false
		}
		if bad(hr) || res == 0 { // z. B. anderer Desktop oder neue Auflösung
			d.failed()
			return false
		}
		if info.present == 0 { // nur der Zeiger hat sich bewegt
			res.release()
			d.dup.call(14)
			if d.filled {
				return true
			}
			if try > 5 {
				d.failed()
				return false
			}
			continue
		}
		ok := d.copy(res, pix)
		res.release()
		d.dup.call(14)
		if !ok {
			d.failed()
			return false
		}
		d.filled, d.fails = true, 0
		return true
	}
}

func (d *duplicator) failed() {
	d.close()
	if d.fails++; d.fails > 3 {
		d.wait = time.Now().Add(10 * time.Second)
	} else {
		d.wait = time.Now().Add(300 * time.Millisecond)
	}
}

func (d *duplicator) copy(res com, pix []byte) bool {
	t := res.query(iidTexture2D)
	if t == 0 {
		return false
	}
	defer t.release()
	var desc texDesc
	t.call(10, uintptr(unsafe.Pointer(&desc)))
	if int(desc.W) != d.w || int(desc.H) != d.h || desc.Format != 87 {
		return false
	}
	d.ctx.call(47, uintptr(d.tex), uintptr(t))
	var m struct {
		p          uintptr
		row, depth uint32
	}
	if _, hr := d.ctx.call(14, uintptr(d.tex), 0, 1, 0, uintptr(unsafe.Pointer(&m))); bad(hr) || m.p == 0 {
		return false
	}
	src := unsafe.Slice((*byte)(unsafe.Pointer(m.p)), int(m.row)*(d.h-1)+d.w*4)
	for y := 0; y < d.h; y++ {
		copy(pix[y*d.w*4:(y+1)*d.w*4], src[y*int(m.row):])
	}
	d.ctx.call(15, uintptr(d.tex), 0)
	return true
}
