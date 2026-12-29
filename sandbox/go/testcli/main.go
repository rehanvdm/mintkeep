// A made-up CLI with one command for each thing that real CLIs do. It keeps its login in a plain file.
package main

import (
	"bufio"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"golang.org/x/term"
)

func login() string { return filepath.Join(os.Getenv("HOME"), ".testcli/token") }
func child(c *exec.Cmd) {
	c.Stdin, c.Stdout, c.Stderr = os.Stdin, os.Stdout, os.Stderr
	err := c.Run()
	if e, ok := err.(*exec.ExitError); ok {
		os.Exit(e.ExitCode())
	} else if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
func main() {
	a := append(os.Args[1:], "", "", "")
	switch a[0] {
	case "login":
		os.MkdirAll(filepath.Dir(login()), 0o700)
		os.WriteFile(login(), []byte(a[1]), 0o600)
	case "whoami":
		b, err := os.ReadFile(login())
		fmt.Println(len(b), err, os.Getuid())
		if err != nil {
			os.Exit(1)
		}
	case "size":
		show := func() {
			w, h, err := term.GetSize(1)
			fmt.Printf("size %dx%d tty %v %v %v term %s %v\n", w, h, term.IsTerminal(0), term.IsTerminal(1), term.IsTerminal(2), os.Getenv("TERM"), err)
		}
		show()
		c := make(chan os.Signal, 1)
		signal.Notify(c, syscall.SIGWINCH)
		if a[1] == "wait" {
			<-c
			show()
		}
	case "password":
		fmt.Print("Password: ")
		p, err := term.ReadPassword(0)
		fmt.Printf("\ngot %d characters %v\n", len(p), err)
	case "ask":
		fmt.Print("Name? ")
		l, _ := bufio.NewReader(os.Stdin).ReadString('\n')
		fmt.Printf("hello %s\n", strings.TrimSpace(l))
	case "sleep":
		fmt.Println("sleeping")
		time.Sleep(30 * time.Second)
	case "tick":
		for i := 0; ; i++ {
			fmt.Println("tick", i)
			time.Sleep(100 * time.Millisecond)
		}
	case "run": // like `doppler run -- command`
		c := exec.Command(a[2], os.Args[4:]...)
		c.Env = append(os.Environ(), "FAKE_SECRET=from-the-vault")
		child(c)
	case "sh":
		child(exec.Command("/bin/sh", "-c", a[1]))
	case "edit": // like `gh pr create` with an editor
		os.WriteFile("/tmp/message.txt", []byte("draft\n"), 0o600)
		c := exec.Command("sh", "-c", os.Getenv("EDITOR")+` "$@"`, "editor", "/tmp/message.txt")
		c.Stdin, c.Stdout, c.Stderr = os.Stdin, os.Stdout, os.Stderr
		fmt.Println("editor:", c.Run())
		b, _ := os.ReadFile("/tmp/message.txt")
		fmt.Printf("message: %s\n", strings.TrimSpace(string(b)))
	case "dial": // a protocol that is not HTTP
		c, err := net.DialTimeout("tcp", a[1], 3*time.Second)
		if err == nil {
			c.SetDeadline(time.Now().Add(3 * time.Second))
			fmt.Fprint(c, "PING\n")
			var l string
			l, err = bufio.NewReader(c).ReadString('\n')
			fmt.Print(l)
		}
		if err != nil {
			fmt.Println("error:", err)
			os.Exit(1)
		}
	case "cat":
		b, err := os.ReadFile(a[1])
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		os.Stdout.Write(b)
	case "write":
		if err := os.WriteFile(a[1], []byte(a[2]), 0o644); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
	case "flood":
		b := []byte(strings.Repeat("x", 1023) + "\n")
		for range 200 << 10 {
			if _, err := os.Stdout.Write(b); err != nil {
				os.Exit(3)
			}
		}
	case "upper":
		b, _ := io.ReadAll(os.Stdin)
		fmt.Print(strings.ToUpper(string(b)))
	case "exec":
		child(exec.Command(a[1], os.Args[3:]...))
	}
}
