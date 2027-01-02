//go:build windows && !mini

package main

// H.265/H.264 über Media Foundation: zuerst die Encoder der Grafikkarte, sonst der von Windows.

import (
	"errors"
	"fmt"
	"runtime"
	"strings"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	mfplat             = windows.NewLazySystemDLL("mfplat.dll")
	pMFStartup         = mfplat.NewProc("MFStartup")
	pMFTEnumEx         = mfplat.NewProc("MFTEnumEx")
	pMFCreateMediaType = mfplat.NewProc("MFCreateMediaType")
	pMFCreateSample    = mfplat.NewProc("MFCreateSample")
	pMFCreateBuffer    = mfplat.NewProc("MFCreateMemoryBuffer")
)

var (
	mfVideo      = guid("73646976-0000-0010-8000-00AA00389B71")
	mfNV12       = guid("3231564E-0000-0010-8000-00AA00389B71")
	mfH264       = guid("34363248-0000-0010-8000-00AA00389B71")
	mfHEVC       = guid("43564548-0000-0010-8000-00AA00389B71")
	mftEncoder   = guid("F79EAC7D-E545-4387-BDEE-D647D7BDE42A")
	iidTransform = guid("BF94C121-5B05-4E6F-8000-BA598961414D")
	iidCodecAPI  = guid("901DB4C7-31CE-41A2-85DC-8FA0BF41B8DA")
	iidEvents    = guid("2CD0BD52-BCD5-4B89-B62C-EADC0C031E7D")
	mtMajor      = guid("48EBA18E-F8C9-4687-BF11-0A74C9F96A8F")
	mtSubtype    = guid("F7E34C9A-42E8-4714-B74B-CB29D72C35E5")
	mtBitrate    = guid("20332624-FB0D-4D9E-BD0D-CBF6786C102E")
	mtInterlace  = guid("E2724BB8-E676-4806-B4B2-A8D6EFB44CCD")
	mtSize       = guid("1652C33D-D6B2-4012-B834-72030849A37D")
	mtRate       = guid("C459A2E8-3D2C-4E44-B132-FEE5156C7BB0")
	mtAspect     = guid("C6376A1E-8D0A-4027-BE45-6D9A0AD39BB6")
	mtProfile    = guid("AD76A80B-2D5C-4E0B-B375-64E520137036")
	mtMatrix     = guid("3E23D450-2C75-4D25-A00E-B91670D12327")
	mtPrimaries  = guid("DBFBE4D7-0740-4EE0-8192-850AB0E21935")
	mtTransfer   = guid("5FB0FCE9-BE5C-4935-A811-EC838F8EED93")
	mtRange      = guid("C21B8EE5-B956-4071-8DAF-325EDF5CAB11")
	mtHeader     = guid("3C036DE7-3AD0-4C9E-9216-EE6D6AC21CB3")
	mftAsync     = guid("F81A699A-649A-497D-8C73-29F8FED6AD7A")
	mftUnlock    = guid("E5666D6B-3422-4EB6-A421-DA7DB1F8E207")
	mftName      = guid("314FFBAE-5B41-4C95-9C19-4E7D586FACE3")
	lowLatency   = guid("9C27891A-ED7A-40E1-88E8-B22727A024EE")
	apiRateMode  = guid("1C0608E9-370C-4710-8A58-CB6181C42423")
	apiMeanRate  = guid("F7222374-2144-4815-B550-A37F8E12EE52")
	apiGOP       = guid("95F31B26-95A4-41AA-9303-246A7FC6EEF1")
	apiBFrames   = guid("8D390AAC-DC5C-4200-B57F-814D04BABAB2")
	apiForceKey  = guid("398C1B98-8353-475A-9EF2-8F265D260345")
	apiSpeed     = guid("98332DF8-03CD-476B-89FA-3F9E442DEC9F") // Güte gegen Tempo
	errNeedMore  = uint32(0xC00D6D72)
	errNewType   = uint32(0xC00D6D61)
	errNoEvents  = uint32(0xC00D3E80)
)

const (
	evNeedInput  = 601
	evHaveOutput = 602
)

func (c com) setU32(k *windows.GUID, v uint32) { c.call(21, uintptr(unsafe.Pointer(k)), uintptr(v)) }
func (c com) setU64(k *windows.GUID, hi, lo int) {
	c.call(22, uintptr(unsafe.Pointer(k)), uintptr(uint64(hi)<<32|uint64(uint32(lo))))
}
func (c com) setGUID(k, v *windows.GUID) {
	c.call(24, uintptr(unsafe.Pointer(k)), uintptr(unsafe.Pointer(v)))
}
func (c com) getU32(k *windows.GUID) (v uint32) {
	c.call(7, uintptr(unsafe.Pointer(k)), uintptr(unsafe.Pointer(&v)))
	return
}

type variant struct {
	vt  uint16
	_   [3]uint16
	val uint64
	_   uint64
}

func (e *mfEncoder) set(k *windows.GUID, vt uint16, v uint64) bool {
	if e.api == 0 {
		return false
	}
	x := variant{vt: vt, val: v}
	_, hr := e.api.call(9, uintptr(unsafe.Pointer(k)), uintptr(unsafe.Pointer(&x)))
	return !bad(hr)
}

type mfEncoder struct {
	t, api, ev com
	codec      byte
	hw         bool
	name       string
	async      bool
	provides   bool
	outSize    uint32
	w, h, fps  int
	n          int64
	need       int
	have       int
	head       []byte
	rate       int
	q          chan func()
	quit       chan struct{}
	pipe       *gpuPipe // Spielemodus: Bilder kommen als Textur
	encQueue
	last int64 // Nummer des zuletzt geholten Pakets
}

type mftType struct{ major, sub windows.GUID }
type outBuffer struct {
	id     uint32
	sample com
	status uint32
	events com
}

func newVideoEncoder(w, h, fps, kbit int, mask byte) (videoEncoder, error) {
	e := &mfEncoder{w: w, h: h, fps: fps, rate: kbit, q: make(chan func()), quit: make(chan struct{})}
	res := make(chan error, 1)
	go func() {
		runtime.LockOSThread() // Thread wird am Ende verworfen
		windows.CoInitializeEx(0, 0)
		err := e.open(mask)
		res <- err
		if err != nil {
			return
		}
		for {
			select {
			case f := <-e.q:
				f()
			case <-e.quit:
				e.free()
				return
			}
		}
	}()
	if err := <-res; err != nil {
		return nil, err
	}
	return e, nil
}

func (e *mfEncoder) open(mask byte) error {
	if pMFTEnumEx.Find() != nil {
		return errors.New("Media Foundation fehlt auf diesem PC")
	}
	if r, _, _ := pMFStartup.Call(0x20070, 1); bad(uint32(r)) {
		return fmt.Errorf("Media Foundation: 0x%08X", uint32(r))
	}
	var errs []string
	try := func(codec byte, hw bool) bool {
		if mask&codec == 0 {
			return false
		}
		acts, err := enumEncoders(codec, hw)
		if err != nil {
			errs = append(errs, err.Error())
		}
		done := false
		for _, a := range acts {
			if !done {
				if err := e.start(a, codec, hw); err != nil {
					errs = append(errs, e.name+": "+err.Error())
					e.free()
				} else {
					done = true
				}
			}
			a.release()
		}
		return done
	}
	// H.265 lohnt sich nur mit Hardware; in Software käme die Bildrate nicht zustande
	if try(codecHEVC, true) || try(codecH264, true) || e.pipe == nil && try(codecH264, false) {
		return nil
	}
	if len(errs) == 0 {
		return errors.New("kein Encoder gefunden")
	}
	return errors.New(strings.Join(errs, "; "))
}

func subtype(codec byte) *windows.GUID {
	if codec == codecHEVC {
		return mfHEVC
	}
	return mfH264
}

func enumEncoders(codec byte, hw bool) ([]com, error) {
	in, out := mftType{*mfVideo, *mfNV12}, mftType{*mfVideo, *subtype(codec)}
	flags := uintptr(1 | 0x40)
	if hw {
		flags = 4 | 0x40
	}
	var list *com
	var n uint32
	cat := *mftEncoder
	a := []uintptr{uintptr(unsafe.Pointer(&cat))}
	if runtime.GOARCH == "arm64" { // dort wandert die GUID in zwei Registern hinein
		p := (*[2]uint64)(unsafe.Pointer(&cat))
		a = []uintptr{uintptr(p[0]), uintptr(p[1])}
	}
	a = append(a, flags, uintptr(unsafe.Pointer(&in)), uintptr(unsafe.Pointer(&out)), uintptr(unsafe.Pointer(&list)), uintptr(unsafe.Pointer(&n)))
	r, _, _ := pMFTEnumEx.Call(a...)
	runtime.KeepAlive(&cat)
	if bad(uint32(r)) {
		return nil, fmt.Errorf("Encoder suchen: 0x%08X", uint32(r))
	}
	if n == 0 || list == nil {
		return nil, nil
	}
	l := append([]com{}, unsafe.Slice(list, n)...)
	windows.CoTaskMemFree(unsafe.Pointer(list))
	return l, nil
}

func (e *mfEncoder) start(act com, codec byte, hw bool) error {
	e.codec, e.hw, e.name = codec, hw, "?"
	e.async, e.provides, e.need, e.have, e.n, e.head = false, false, 0, 0, 0, nil
	e.encQueue, e.last = encQueue{}, -1
	var p *uint16
	var l uint32
	if _, hr := act.call(13, uintptr(unsafe.Pointer(mftName)), uintptr(unsafe.Pointer(&p)), uintptr(unsafe.Pointer(&l))); !bad(hr) && p != nil {
		e.name = windows.UTF16PtrToString(p)
		windows.CoTaskMemFree(unsafe.Pointer(p))
	}
	if codec == codecHEVC {
		e.name = "H.265, " + e.name
	} else {
		e.name = "H.264, " + e.name
	}
	if err := act.try("starten", 33, uintptr(unsafe.Pointer(iidTransform)), uintptr(unsafe.Pointer(&e.t))); err != nil {
		return err
	}
	var at com
	if e.t.call(8, uintptr(unsafe.Pointer(&at))); at != 0 {
		if at.getU32(mftAsync) != 0 {
			e.async = true
			at.setU32(mftUnlock, 1)
		}
		at.setU32(lowLatency, 1)
		aware := at.getU32(mftD3DAware) != 0
		at.release()
		if e.pipe != nil && !aware {
			return errors.New("nimmt keine Texturen")
		}
	}
	if e.pipe != nil { // gehört der Encoder zu einer anderen Grafikkarte, scheitert es hier
		if err := e.t.try("Grafikkarte", 23, 2, uintptr(e.pipe.mgr)); err != nil {
			return err
		}
	}
	e.api = e.t.query(iidCodecAPI)
	if !e.set(apiRateMode, 19, 4) { // möglichst wenig Verzögerung, sonst gleichmäßige Rate
		e.set(apiRateMode, 19, 0)
	}
	e.setRate(e.rate)
	e.set(lowLatency, 11, 0xffff)
	e.set(apiBFrames, 19, 0)
	e.set(apiGOP, 19, uint64(e.fps*600))
	if !hw {
		e.set(apiSpeed, 19, 20)
	}
	typ := func(out bool) com {
		var t com
		pMFCreateMediaType.Call(uintptr(unsafe.Pointer(&t)))
		t.setGUID(mtMajor, mfVideo)
		if out {
			t.setGUID(mtSubtype, subtype(codec))
			t.setU32(mtBitrate, uint32(e.rate)*1000)
			if codec == codecHEVC {
				t.setU32(mtProfile, 1)
			} else {
				t.setU32(mtProfile, 100)
			}
		} else {
			t.setGUID(mtSubtype, mfNV12)
		}
		t.setU32(mtInterlace, 2)
		t.setU64(mtSize, e.w, e.h)
		t.setU64(mtRate, e.fps, 1)
		t.setU64(mtAspect, 1, 1)
		t.setU32(mtMatrix, 1)
		t.setU32(mtPrimaries, 2)
		t.setU32(mtTransfer, 5)
		t.setU32(mtRange, 2)
		return t
	}
	ot := typ(true)
	defer ot.release()
	err := e.t.try("Ausgabe", 16, 0, uintptr(ot), 0)
	if err != nil && codec == codecH264 { // ältere Encoder kennen nur das Hauptprofil
		ot.setU32(mtProfile, 77)
		err = e.t.try("Ausgabe", 16, 0, uintptr(ot), 0)
	}
	for err != nil && e.rate > 100000 { // so viel Datenrate kann dieser Encoder nicht
		e.setRate(e.rate * 3 / 4)
		ot.setU32(mtBitrate, uint32(e.rate)*1000)
		err = e.t.try("Ausgabe", 16, 0, uintptr(ot), 0)
	}
	if err != nil {
		return err
	}
	it := typ(false)
	defer it.release()
	if err := e.t.try("Eingabe", 15, 0, uintptr(it), 0); err != nil {
		return err
	}
	if err := e.outInfo(); err != nil {
		return err
	}
	if e.async {
		if e.ev = e.t.query(iidEvents); e.ev == 0 {
			return errors.New("meldet keine Ereignisse")
		}
	}
	for _, m := range []uintptr{0x10000000, 0x10000003} {
		if err := e.t.try("Beginn", 23, m, 0); err != nil {
			return err
		}
	}
	// Probe: Grafiktreiber melden Encoder mitunter an, obwohl sie nichts liefern
	var feed func() (com, error)
	if e.pipe != nil {
		feed = e.pipe.convert
	} else {
		gray := make([]byte, e.w*e.h*3/2)
		for i := range gray {
			gray[i] = 128
		}
		feed = func() (com, error) { return nvSample(gray) }
	}
	for i := 0; i < 12; i++ {
		if b, _, err := e.feed(feed, i == 0, 300*time.Millisecond); err != nil {
			return err
		} else if len(b) > 0 {
			e.encQueue = encQueue{}
			return nil
		}
	}
	return errors.New("liefert kein Bild")
}

func (e *mfEncoder) outInfo() error {
	var info struct{ flags, size, align uint32 }
	if err := e.t.try("Ausgabeformat", 7, 0, uintptr(unsafe.Pointer(&info))); err != nil {
		return err
	}
	e.provides, e.outSize = info.flags&0x300 != 0, max32(info.size, uint32(e.w*e.h*3/2))
	var t com
	if e.t.call(18, 0, uintptr(unsafe.Pointer(&t))); t != 0 {
		var n uint32
		if _, hr := t.call(14, uintptr(unsafe.Pointer(mtHeader)), uintptr(unsafe.Pointer(&n))); !bad(hr) && n > 0 && n < 4096 {
			b := make([]byte, n)
			if _, hr := t.call(15, uintptr(unsafe.Pointer(mtHeader)), uintptr(unsafe.Pointer(&b[0])), uintptr(n), 0); !bad(hr) {
				e.head = b
			}
		}
		t.release()
	}
	return nil
}

func max32(a, b uint32) uint32 {
	if a > b {
		return a
	}
	return b
}

func newSample(size int) (s, b com, err error) {
	pMFCreateSample.Call(uintptr(unsafe.Pointer(&s)))
	pMFCreateBuffer.Call(uintptr(size), uintptr(unsafe.Pointer(&b)))
	if s == 0 || b == 0 {
		s.release()
		b.release()
		return 0, 0, errors.New("zu wenig Speicher")
	}
	s.call(42, uintptr(b))
	return
}

// events holt Meldungen eines Hardware-Encoders ab, höchstens bis zur Frist.
func (e *mfEncoder) events(until time.Time, ok func() bool) error {
	for !ok() {
		var ev com
		_, hr := e.ev.call(3, 1, uintptr(unsafe.Pointer(&ev)))
		if hr == errNoEvents {
			if time.Now().After(until) {
				return nil
			}
			if e.pipe != nil {
				time.Sleep(200 * time.Microsecond)
			} else {
				time.Sleep(500 * time.Microsecond)
			}
			continue
		}
		if bad(hr) {
			return fmt.Errorf("Ereignis: 0x%08X", hr)
		}
		var t uint32
		ev.call(33, uintptr(unsafe.Pointer(&t)))
		ev.release()
		switch t {
		case evNeedInput:
			e.need++
		case evHaveOutput:
			e.have++
		}
	}
	return nil
}

func (e *mfEncoder) encode(nv []byte, key bool, wait time.Duration) ([]byte, bool, error) {
	return e.feed(func() (com, error) { return nvSample(nv) }, key, wait)
}

func nvSample(nv []byte) (com, error) {
	s, b, err := newSample(len(nv))
	if err != nil {
		return 0, err
	}
	defer b.release()
	var p *byte
	if err := b.try("Puffer", 3, uintptr(unsafe.Pointer(&p)), 0, 0); err != nil {
		s.release()
		return 0, err
	}
	copy(unsafe.Slice(p, len(nv)), nv)
	b.call(4)
	b.call(6, uintptr(len(nv)))
	return s, nil
}

// feed holt sich ein Bild, sobald der Encoder eines annimmt, und wartet auf das Paket.
func (e *mfEncoder) feed(next func() (com, error), key bool, wait time.Duration) ([]byte, bool, error) {
	until := time.Now().Add(wait)
	if e.async {
		if err := e.events(until, func() bool { return e.need > 0 }); err != nil {
			return nil, false, err
		}
		if e.need == 0 { // noch beschäftigt: dieses Bild auslassen
			p, err := e.packet()
			if len(p.data) > 0 {
				e.ready = append(e.ready, p)
			}
			b, k := e.pop()
			return b, k, err
		}
	}
	if key {
		e.set(apiForceKey, 19, 1)
	}
	s, err := next()
	if err != nil {
		return nil, false, err
	}
	defer s.release()
	d := int64(10000000 / e.fps)
	s.call(36, uintptr(e.n*d))
	s.call(38, uintptr(d))
	e.n++
	if err := e.t.try("Bild übergeben", 24, 0, uintptr(s), 0); err != nil {
		return nil, false, err
	}
	if e.async {
		e.need--
	}
	err = e.gather(e.n-1, until, e.packet, func(t time.Time) (bool, error) {
		if !e.async { // liefert sofort oder erst mit dem nächsten Bild
			return false, nil
		}
		err := e.events(t, func() bool { return e.have > 0 })
		return e.have > 0, err
	})
	b, k := e.pop()
	return b, k, err
}

// packet holt ein Paket ab und bestimmt an seiner Zeit, zu welchem Bild es gehört.
func (e *mfEncoder) packet() (encPacket, error) {
	b, k, t, err := e.output()
	if len(b) == 0 || err != nil {
		return encPacket{}, err
	}
	d := int64(10000000 / e.fps)
	n := (t + d/2) / d
	if n <= e.last || n >= e.n { // Zeit fehlt oder stimmt nicht
		n = e.n - 1
	}
	e.last = n
	return encPacket{b, k, n}, nil
}

// output holt höchstens ein fertiges Paket ab.
func (e *mfEncoder) output() (out []byte, key bool, at int64, err error) {
	at = -1
	for i := 0; i < 8; i++ {
		if e.async {
			if e.have == 0 {
				return
			}
			e.have--
		}
		o := outBuffer{}
		var own, buf com
		if !e.provides {
			if own, buf, err = newSample(int(e.outSize)); err != nil {
				return
			}
			o.sample = own
			buf.release()
		}
		var st uint32
		_, hr := e.t.call(25, 0, 1, uintptr(unsafe.Pointer(&o)), uintptr(unsafe.Pointer(&st)))
		o.events.release()
		if hr == errNewType {
			own.release()
			if err = e.newType(); err != nil {
				return
			}
			continue
		}
		if bad(hr) {
			own.release()
			if hr == errNeedMore {
				return
			}
			return nil, false, -1, fmt.Errorf("Paket holen: 0x%08X", hr)
		}
		if o.sample == 0 {
			continue
		}
		if _, hr := o.sample.call(35, uintptr(unsafe.Pointer(&at))); bad(hr) {
			at = -1
		}
		var b com
		o.sample.call(41, uintptr(unsafe.Pointer(&b)))
		if b != 0 {
			var p *byte
			var n uint32
			if _, hr := b.call(3, uintptr(unsafe.Pointer(&p)), 0, uintptr(unsafe.Pointer(&n))); !bad(hr) {
				data := unsafe.Slice(p, n)
				k, head := isKeyPacket(data, e.codec)
				if k && !head {
					out = append(out, e.head...)
				}
				key = key || k
				out = append(out, data...)
				b.call(4)
			}
			b.release()
		}
		o.sample.release()
		return // genau ein Bild je Paket; liegt noch eines bereit, folgt es beim nächsten Aufruf
	}
	return
}

func (e *mfEncoder) newType() error {
	var t com
	if err := e.t.try("neues Format", 14, 0, 0, uintptr(unsafe.Pointer(&t))); err != nil {
		return err
	}
	defer t.release()
	if err := e.t.try("neues Format", 16, 0, uintptr(t), 0); err != nil {
		return err
	}
	return e.outInfo()
}

func (e *mfEncoder) do(f func()) {
	done := make(chan struct{})
	e.q <- func() { defer close(done); f() }
	<-done
}

func (e *mfEncoder) Encode(nv []byte, key bool) (b []byte, k bool, err error) {
	e.do(func() { b, k, err = e.encode(nv, key, 60*time.Millisecond) })
	return
}

// More liefert weitere fertige Pakete, falls der Encoder etwas aufzuholen hatte.
func (e *mfEncoder) More() (b []byte, k bool) {
	e.do(func() { b, k = e.pop() })
	return
}
func (e *mfEncoder) SetRate(kbit int) {
	e.do(func() { e.setRate(kbit) })
}
func (e *mfEncoder) setRate(kbit int) {
	e.rate = kbit
	e.set(apiMeanRate, 19, uint64(kbit)*1000)
	if e.pipe != nil { // kein Bild darf viel größer sein als die anderen, sonst stockt die Leitung (drei Bilder; manche Treiber rechnen hier in Byte)
		e.set(apiBuffer, 19, uint64(kbit)*1000/uint64(e.fps)*3)
	}
}
func (e *mfEncoder) Info() (byte, bool, string) { return e.codec, e.hw, e.name }
func (e *mfEncoder) Close()                     { close(e.quit) }
func (e *mfEncoder) free() {
	if e.t != 0 {
		e.t.call(23, 0x10000001, 0)
	}
	e.ev.release()
	e.api.release()
	e.t.release()
}
