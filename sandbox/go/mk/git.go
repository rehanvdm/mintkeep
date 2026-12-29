// git-mk is the git of this machine with one part replaced: the helper that talks https. For github.com the helper runs
// in the VM with MintKeep's login. Files, hooks, signing and editors stay as they are.
package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
)

var hosts = []string{"github.com", "gist.github.com"}

// rules go first in git's config, so they win from a rule of the user that sends github.com to ssh. An ssh address of
// GitHub also goes over https, because MintKeep has no ssh key.
func rules() (s string) {
	for _, h := range hosts {
		s += fmt.Sprintf("[url \"https://%s/\"]\n", h)
		for _, from := range []string{"https://" + h + "/", "git@" + h + ":", "ssh://git@" + h + "/"} {
			s += "\tinsteadOf = " + from + "\n\tpushInsteadOf = " + from + "\n"
		}
	}
	return s
}

const programs = "libexec/git-core"

// realGit is the first git on PATH that is not this program.
func realGit() string {
	self, _ := os.Executable()
	self, _ = filepath.EvalSymlinks(self)
	for _, d := range filepath.SplitList(os.Getenv("PATH")) {
		p := filepath.Join(d, "git")
		if i, err := os.Stat(p); err != nil || i.IsDir() || i.Mode()&0o111 == 0 {
			continue
		}
		if r, _ := filepath.EvalSymlinks(p); r != self {
			return p
		}
	}
	fail(127, "git is not installed on this Mac.")
	return ""
}

func output(name string, args ...string) string {
	b, _ := exec.Command(name, args...).Output()
	return strings.TrimSpace(string(b))
}

// gitView makes a copy of git's program folder, as links, with our https helper in it. It has the same place in its
// parent folder as the real one, because git finds its templates from there. It is made once per git version.
func gitView(dir, git string) (string, error) {
	real, _ := filepath.EvalSymlinks(git)
	i, err := os.Stat(real)
	if err != nil {
		return "", err
	}
	xcode, _ := os.Readlink("/var/db/xcode_select_link") // /usr/bin/git starts the one of this folder
	h := sha256.Sum256([]byte(fmt.Sprint("2", rules(), git, real, i.ModTime().UnixNano(), xcode, os.Getenv("GIT_EXEC_PATH"))))
	view := filepath.Join(dir, "git", hex.EncodeToString(h[:8]))
	if _, err := os.Stat(filepath.Join(view, "gitconfig")); err == nil {
		return view, nil
	}
	core := output(git, "--exec-path")
	entries, err := os.ReadDir(core)
	if err != nil {
		return "", err
	}
	self, _ := os.Executable()
	self, _ = filepath.EvalSymlinks(self)
	tmp := view + "." + strconv.Itoa(os.Getpid())
	defer os.RemoveAll(tmp)
	if err := os.MkdirAll(filepath.Join(tmp, programs), 0o755); err != nil {
		return "", err
	}
	prefix := filepath.Join(core, "../..")
	around, _ := os.ReadDir(prefix)
	for _, e := range around {
		if e.Name() != "libexec" {
			os.Symlink(filepath.Join(prefix, e.Name()), filepath.Join(tmp, e.Name()))
		}
	}
	for _, e := range entries {
		to := filepath.Join(core, e.Name())
		if e.Name() == "git-remote-https" || e.Name() == "git-remote-http" {
			to = self
		}
		if err := os.Symlink(to, filepath.Join(tmp, programs, e.Name())); err != nil {
			return "", err
		}
	}
	if err := os.Symlink(core, filepath.Join(tmp, "real")); err != nil {
		return "", err
	}
	// The system settings that git has now, after our rules.
	system := ""
	seen := map[string]bool{}
	for _, l := range strings.Split(output(git, "config", "--system", "--list", "--show-origin"), "\n") {
		if f, _, ok := strings.Cut(strings.TrimPrefix(l, "file:"), "\t"); ok && !seen[f] {
			seen[f] = true
			system += fmt.Sprintf("[include]\n\tpath = %q\n", strings.Trim(f, `"`))
		}
	}
	os.WriteFile(filepath.Join(tmp, "gitconfig-alone"), []byte(rules()), 0o644)
	if err := os.WriteFile(filepath.Join(tmp, "gitconfig"), []byte(rules()+system), 0o644); err != nil {
		return "", err
	}
	if err := os.Rename(tmp, view); err != nil {
		if _, e := os.Stat(filepath.Join(view, "gitconfig")); e != nil { // not another git-mk that was faster
			return "", err
		}
	}
	return view, nil
}

func runGit(dir string) {
	git := realGit()
	view, err := gitView(dir, git)
	if err != nil {
		fail(127, "can't prepare git:", err)
	}
	system := "gitconfig"
	if v := os.Getenv("GIT_CONFIG_NOSYSTEM"); v != "" && v != "0" && v != "false" {
		system = "gitconfig-alone"
		os.Unsetenv("GIT_CONFIG_NOSYSTEM")
	}
	os.Setenv("GIT_CONFIG_SYSTEM", filepath.Join(view, system))
	os.Setenv("GIT_EXEC_PATH", filepath.Join(view, programs))
	shown, _ := json.Marshal(os.Args[1:])
	os.Setenv(shownArgs, string(shown))
	fail(126, syscall.Exec(git, append([]string{"git"}, os.Args[1:]...), os.Environ()))
}

// shownArgs has what the user typed, for MintKeep's list: git gives its helper other arguments.
const shownArgs = "MINTKEEP_GIT_ARGS"

// remoteHTTPS returns only for GitHub. Every other host gets git's own helper.
func remoteHTTPS() {
	url := ""
	if len(os.Args) > 1 {
		url = os.Args[len(os.Args)-1]
	}
	for _, h := range hosts {
		if strings.HasPrefix(strings.ToLower(url), "https://"+h+"/") {
			return
		}
	}
	real := filepath.Join(os.Getenv("GIT_EXEC_PATH"), "../../real", filepath.Base(os.Args[0]))
	fail(126, syscall.Exec(real, os.Args, os.Environ()))
}

// gitPaths are the folders outside the current one that a push or fetch reads: the repository of a worktree, and the
// objects of a repository made with --reference.
func gitPaths(env map[string]string) (paths []string) {
	d := env["GIT_DIR"]
	if d == "" {
		return nil
	}
	d, _ = filepath.Abs(d)
	if r, err := filepath.EvalSymlinks(d); err == nil {
		d = r
	}
	env["GIT_DIR"] = d
	common := d
	if b, err := os.ReadFile(filepath.Join(d, "commondir")); err == nil {
		if common = strings.TrimSpace(string(b)); !filepath.IsAbs(common) {
			common = filepath.Join(d, common)
		}
	}
	paths = append(paths, d, common)
	b, _ := os.ReadFile(filepath.Join(common, "objects/info/alternates"))
	for _, l := range strings.Fields(string(b)) {
		if filepath.IsAbs(l) {
			paths = append(paths, l)
		}
	}
	return paths
}
