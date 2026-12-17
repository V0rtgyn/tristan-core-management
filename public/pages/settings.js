import { api } from "../assets/api.js";
import { state, can } from "../assets/store.js";
import {
  h, icon, toast, modal, confirmDialog, table, loading, errorBox,
  field, selectEl, formData, fmtDT, fmtInt, badge,
} from "../assets/ui.js";

const ROLE_LABEL = { admin: "Admin", noc: "NOC", field: "Teknisi lapangan", viewer: "Viewer" };
const ROLE_OPTIONS = [
  { value: "admin", label: "Admin" },
  { value: "noc", label: "NOC" },
  { value: "field", label: "Teknisi lapangan" },
  { value: "viewer", label: "Viewer" },
];

function roleLabel(role) { return ROLE_LABEL[role] || role || "—"; }

function accessCard(title, message) {
  return h("div", { class: "card" },
    h("div", { class: "empty" },
      h("strong", {}, title),
      h("p", { class: "tiny", style: { marginTop: "6px" } }, message),
    ),
  );
}

function cfgChip(on) {
  return h("span", { class: `badge ${on ? "free" : "retired"}` }, on ? "Terkonfigurasi" : "Belum diset");
}

export default async function render(el, params, hit) {
  el.replaceChildren();

  const pageHead = h("div", { class: "page-head" },
    h("div", {},
      h("h1", {}, "Pengaturan"),
      h("p", {}, "Identitas organisasi, integrasi, pengguna, dan keamanan akun."),
    ),
  );

  if (!can("admin")) {
    el.append(pageHead, accessCard("Akses khusus admin",
      "Halaman pengaturan hanya dapat dibuka oleh role Admin. Hubungi administrator bila Anda perlu mengubah konfigurasi."));
    return;
  }

  loading(el, "Memuat pengaturan");

  let data;
  try {
    data = await api.get("/api/settings");
  } catch (ex) {
    el.replaceChildren(pageHead, errorBox(ex.status === 403
      ? "Anda tidak memiliki akses ke pengaturan (khusus Admin)."
      : ex.message));
    return;
  }

  const s = data.settings || {};
  const integrations = data.integrations || {};
  state.settings = { ...s };

  el.replaceChildren(pageHead);

  /* ── Helper simpan form pengaturan ────────────────────────────────────── */
  function bindSettingsForm(form, errEl, buildPayload, after) {
    const submit = async (btn) => {
      if (!form.checkValidity()) { form.reportValidity(); return; }
      errEl.hidden = true;
      const label = btn.textContent;
      btn.disabled = true;
      btn.textContent = "Menyimpan…";
      try {
        const payload = buildPayload(formData(form));
        await api.patch("/api/settings", payload);
        Object.assign(state.settings, payload);
        toast("Pengaturan disimpan", "ok");
        after?.(payload);
      } catch (ex) {
        errEl.textContent = ex.message;
        errEl.hidden = false;
      } finally {
        btn.disabled = false;
        btn.textContent = label;
      }
    };
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const btn = form.querySelector('button[type="submit"]');
      if (btn && !btn.disabled) submit(btn);
    });
    return submit;
  }

  /* ── Organisasi ───────────────────────────────────────────────────────── */
  const orgErr = h("div", { class: "error-box", hidden: true });
  const orgForm = h("form", { class: "form-grid", novalidate: true },
    h("div", { class: "full" },
      field("Nama organisasi", h("input", {
        name: "org_name", value: s.org_name ?? "", required: true, maxlength: 120,
        placeholder: "Alinea Core",
      })),
    ),
    h("div", { class: "full" },
      field("Tagline", h("input", {
        name: "org_tagline", value: s.org_tagline ?? "", maxlength: 160,
        placeholder: "Core Fiber & Backbone Management",
      })),
    ),
    h("div", { class: "full" },
      field("Kontak dukungan", h("input", {
        name: "support_contact", value: s.support_contact ?? "", maxlength: 200,
        placeholder: "WA / telepon / email NOC",
      }), "Ditampilkan pada komunikasi gangguan pelanggan."),
      orgErr,
    ),
    h("div", { class: "form-actions full" },
      h("button", { class: "btn primary", type: "submit" }, "Simpan organisasi"),
    ),
  );
  bindSettingsForm(orgForm, orgErr, (d) => ({
    org_name: (d.org_name || "").trim(),
    org_tagline: (d.org_tagline || "").trim(),
    support_contact: (d.support_contact || "").trim(),
  }), (payload) => {
    if (!state.meta) state.meta = {};
    state.meta.org = { name: payload.org_name, tagline: payload.org_tagline };
    const brand = document.querySelector(".brand strong");
    if (brand) brand.textContent = payload.org_name || "Alinea Core";
  });

  const orgCard = h("div", { class: "card" },
    h("div", { class: "card-head" }, h("h3", {}, "Organisasi")),
    h("p", { class: "tiny", style: { marginBottom: "14px" } },
      "Identitas ini dipakai di sidebar dan komunikasi internal."),
    orgForm,
  );

  /* ── Integrasi ────────────────────────────────────────────────────────── */
  const promChip = h("span", {});
  const rlChip = h("span", {});
  const refreshChips = () => {
    promChip.replaceChildren(cfgChip(!!(state.settings.prometheus_url || "").trim()));
    const rlReady = !!(
      (state.settings.rlradius_base || "").trim() &&
      state.settings.rlradius_api_key_set &&
      state.settings.rlradius_secret_key_set
    );
    rlChip.replaceChildren(cfgChip(rlReady));
  };

  const intErr = h("div", { class: "error-box", hidden: true });
  const intForm = h("form", { class: "form-grid", novalidate: true },
    h("div", { class: "full" },
      h("div", { class: "field" },
        h("div", { class: "field-top" }, h("label", {}, "URL Prometheus"), promChip),
        h("input", {
          name: "prometheus_url", value: s.prometheus_url ?? "", maxlength: 500,
          placeholder: "http://prometheus:9090", inputmode: "url",
        }),
        h("span", { class: "help" }, "Dipakai halaman Backbone untuk status perangkat."),
      ),
    ),
    h("div", { class: "full" },
      h("div", { class: "field" },
        h("div", { class: "field-top" }, h("label", {}, "Basis RLRadius"), rlChip),
        h("input", {
          name: "rlradius_base", value: s.rlradius_base ?? "", maxlength: 500,
          placeholder: "https://alineanetwork.rlradius.app", inputmode: "url",
        }),
        h("span", { class: "help" }, "Dipakai untuk sinkronisasi pelanggan dari portal RLRadius."),
      ),
    ),
    h("div", { class: "form-grid full" },
      h("div", { class: "field" },
        field("API key RLRadius", h("input", {
          name: "rlradius_api_key", type: "password", autocomplete: "new-password", maxlength: 300,
          placeholder: s.rlradius_api_key_set ? "Tersimpan — isi untuk mengganti" : "X-API-KEY",
        }), "Dikirim sebagai header X-API-KEY."),
      ),
      h("div", { class: "field" },
        field("Secret key RLRadius", h("input", {
          name: "rlradius_secret_key", type: "password", autocomplete: "new-password", maxlength: 300,
          placeholder: s.rlradius_secret_key_set ? "Tersimpan — isi untuk mengganti" : "secret key HMAC",
        }), "Hanya disimpan di server; tidak pernah ditampilkan kembali."),
      ),
    ),
    h("div", { class: "full tiny" },
      "Biarkan kolom kredensial kosong untuk mempertahankan nilai tersimpan.",
    ),
    h("div", { class: "full" },
      intErr,
    ),
    h("div", { class: "form-actions full" },
      h("button", { class: "btn primary", type: "submit" }, "Simpan integrasi"),
      h("button", {
        class: "btn ghost sm", type: "button",
        onclick: async () => {
          if (!(await confirmDialog("Hapus API key dan secret key RLRadius dari server?", { title: "Hapus kredensial" }))) return;
          try {
            await api.patch("/api/settings", { rlradius_api_key: "", rlradius_secret_key: "" });
            state.settings.rlradius_api_key_set = false;
            state.settings.rlradius_secret_key_set = false;
            intForm.rlradius_api_key.value = "";
            intForm.rlradius_secret_key.value = "";
            intForm.rlradius_api_key.placeholder = "X-API-KEY";
            intForm.rlradius_secret_key.placeholder = "secret key HMAC";
            refreshChips();
            toast("Kredensial RLRadius dihapus", "ok");
          } catch (ex) {
            intErr.textContent = ex.message;
            intErr.hidden = false;
          }
        },
      }, "Hapus kredensial"),
    ),
  );
  bindSettingsForm(intForm, intErr, (d) => {
    const payload = {
      prometheus_url: (d.prometheus_url || "").trim(),
      rlradius_base: (d.rlradius_base || "").trim(),
    };
    const key = (d.rlradius_api_key || "").trim();
    const secret = (d.rlradius_secret_key || "").trim();
    if (key) payload.rlradius_api_key = key;
    if (secret) payload.rlradius_secret_key = secret;
    return payload;
  }, (payload) => {
    if (payload.rlradius_api_key) {
      state.settings.rlradius_api_key_set = true;
      intForm.rlradius_api_key.value = "";
      intForm.rlradius_api_key.placeholder = "Tersimpan — isi untuk mengganti";
    }
    if (payload.rlradius_secret_key) {
      state.settings.rlradius_secret_key_set = true;
      intForm.rlradius_secret_key.value = "";
      intForm.rlradius_secret_key.placeholder = "Tersimpan — isi untuk mengganti";
    }
    refreshChips();
  });
  refreshChips();

  const intCard = h("div", { class: "card" },
    h("div", { class: "card-head" }, h("h3", {}, "Integrasi")),
    h("p", { class: "tiny", style: { marginBottom: "14px" } },
      "Status Prometheus di halaman Backbone memakai URL di bawah; biarkan kosong bila belum tersedia."),
    intForm,
  );

  /* ── Peta dasar ───────────────────────────────────────────────────────── */
  const mapStatus = h("div", { class: "tiny" }, "Memuat status basemap…");
  const mapErr = h("div", { class: "error-box", hidden: true });

  const mapForm = h("form", { class: "form-grid", novalidate: true },
    h("div", { class: "full" },
      field("Berkas PMTiles di server", h("input", {
        name: "map_pmtiles_file", value: s.map_pmtiles_file ?? "", maxlength: 500,
        placeholder: "data/map/indonesia.pmtiles",
      }), "Path absolut atau relatif terhadap direktori aplikasi. Berkas harus berekstensi .pmtiles."),
    ),
    h("div", { class: "full" },
      field("Kunci MapTiler (opsional)", h("input", {
        name: "map_maptiler_key", type: "password", autocomplete: "new-password", maxlength: 200,
        placeholder: s.map_maptiler_key_set ? "Tersimpan — isi untuk mengganti" : "kunci API MapTiler",
      }), "Dipakai untuk layer satelit dan jalan. Batasi kunci ke core.alineanetwork.id di dashboard MapTiler; tile di-cache di server."),
    ),
    h("div", { class: "full" }, mapStatus),
    h("div", { class: "full" }, mapErr),
    h("div", { class: "form-actions full" },
      h("button", { class: "btn primary", type: "submit" }, "Simpan peta"),
      h("button", {
        class: "btn ghost sm", type: "button",
        onclick: async () => {
          if (!(await confirmDialog("Hapus kunci MapTiler dari server? Layer satelit dan jalan tidak akan tampil.", { title: "Hapus kunci MapTiler" }))) return;
          try {
            await api.patch("/api/settings", { map_maptiler_key: "" });
            state.settings.map_maptiler_key_set = false;
            mapForm.map_maptiler_key.value = "";
            mapForm.map_maptiler_key.placeholder = "kunci API MapTiler";
            toast("Kunci MapTiler dihapus", "ok");
            loadMapStatus();
          } catch (ex) {
            mapErr.textContent = ex.message;
            mapErr.hidden = false;
          }
        },
      }, "Hapus kunci"),
    ),
  );

  const fmtBytes = (bytes) => {
    if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1).replace(".", ",")} GB`;
    return `${fmtInt(Math.max(1, Math.round(bytes / 1024 / 1024)))} MB`;
  };

  async function loadMapStatus() {
    try {
      const st = await api.get("/api/map/status");
      const chip = st.available
        ? h("span", { class: "chip ok" }, "PMTiles siap")
        : h("span", { class: "chip warn" }, "PMTiles belum ada");
      mapStatus.replaceChildren(
        h("div", { class: "row wrap", style: { gap: "8px" } },
          chip,
          h("span", {}, st.available ? `${fmtBytes(st.size)} · ${st.path}` : st.path),
        ),
      );
      state.settings.map_maptiler_key_set = st.maptiler_key_set;
    } catch (ex) {
      mapStatus.textContent = `Status basemap tidak dapat dimuat: ${ex.message}`;
    }
  }

  bindSettingsForm(mapForm, mapErr, (d) => {
    const payload = { map_pmtiles_file: (d.map_pmtiles_file || "").trim() };
    const key = (d.map_maptiler_key || "").trim();
    if (key) payload.map_maptiler_key = key;
    return payload;
  }, (payload) => {
    if (payload.map_maptiler_key) {
      state.settings.map_maptiler_key_set = true;
      mapForm.map_maptiler_key.value = "";
      mapForm.map_maptiler_key.placeholder = "Tersimpan — isi untuk mengganti";
    }
    loadMapStatus();
  });

  const mapCard = h("div", { class: "card" },
    h("div", { class: "card-head" }, h("h3", {}, "Peta dasar")),
    h("p", { class: "tiny", style: { marginBottom: "14px" } },
      "PMTiles disajikan langsung oleh aplikasi (tanpa kuota, tetap jalan saat internet terbatas). " +
      "Tile MapTiler diproksi dan di-cache di server: kunci tidak sampai ke browser dan tiap tile " +
      "hanya diambil sekali dari MapTiler."),
    mapForm,
  );
  if (can("admin")) loadMapStatus();

  /* ── Pengguna ─────────────────────────────────────────────────────────── */
  const usersBody = h("div", {});

  function openCreateUser() {
    const err = h("div", { class: "error-box", hidden: true });
    const form = h("form", { class: "form-grid", novalidate: true },
      h("div", { class: "full" },
        field("Username", h("input", {
          name: "username", required: true, maxlength: 60, autocomplete: "off",
          placeholder: "mis. budi.santoso",
        }), "Huruf kecil; spasi otomatis diganti titik."),
      ),
      h("div", { class: "full" },
        field("Nama lengkap", h("input", { name: "name", required: true, maxlength: 120, placeholder: "Budi Santoso" })),
      ),
      field("Role", selectEl(ROLE_OPTIONS, "field", { name: "role" })),
      field("Password", h("input", {
        name: "password", type: "password", required: true, minlength: 8,
        autocomplete: "new-password", placeholder: "Minimal 8 karakter",
      })),
      h("div", { class: "full" }, err),
    );

    const m = modal({
      title: "Tambah pengguna",
      body: form,
      actions: [
        { label: "Batal", class: "ghost" },
        { label: "Simpan", class: "primary", onClick: async (e) => {
          const btn = e.currentTarget;
          if (!form.checkValidity()) { form.reportValidity(); return false; }
          err.hidden = true;
          const label = btn.textContent;
          btn.disabled = true;
          btn.textContent = "Menyimpan…";
          try {
            const d = formData(form);
            await api.post("/api/users", d);
            toast(`Pengguna ${d.username} dibuat`, "ok");
            await loadUsers();
            return true;
          } catch (ex) {
            err.textContent = ex.message;
            err.hidden = false;
            return false;
          } finally {
            btn.disabled = false;
            btn.textContent = label;
          }
        } },
      ],
    });

    form.addEventListener("submit", (e) => {
      e.preventDefault();
      m.box.querySelector(".modal-foot .btn.primary")?.click();
    });
  }

  function openEditUser(u) {
    const self = u.id === state.user.id;
    const err = h("div", { class: "error-box", hidden: true });
    const form = h("form", { class: "form-grid", novalidate: true },
      h("div", { class: "full" },
        field("Nama lengkap", h("input", {
          name: "name", required: true, maxlength: 120, value: u.name ?? "",
        })),
      ),
      field("Role", selectEl(ROLE_OPTIONS, u.role, { name: "role", disabled: self })),
      h("div", { class: "field" },
        h("label", {}, "Status akun"),
        h("label", { class: "check-row" },
          h("input", { type: "checkbox", name: "active", checked: !!u.active, disabled: self }),
          " Akun aktif",
        ),
      ),
      self ? h("p", { class: "tiny full" },
        "Anda tidak dapat menurunkan role atau menonaktifkan akun sendiri.") : null,
      h("div", { class: "full" }, err),
    );

    const m = modal({
      title: `Edit pengguna — ${u.username}`,
      body: form,
      actions: [
        { label: "Batal", class: "ghost" },
        { label: "Simpan", class: "primary", onClick: async (e) => {
          const btn = e.currentTarget;
          if (!form.checkValidity()) { form.reportValidity(); return false; }
          err.hidden = true;
          const label = btn.textContent;
          btn.disabled = true;
          btn.textContent = "Menyimpan…";
          try {
            const d = formData(form);
            const payload = self
              ? { name: (d.name || "").trim() }
              : { name: (d.name || "").trim(), role: d.role, active: !!d.active };
            await api.patch(`/api/users/${u.id}`, payload);
            toast("Pengguna diperbarui", "ok");
            if (self && payload.name) {
              state.user.name = payload.name;
              const chip = document.querySelector(".user-chip .who strong");
              if (chip) chip.textContent = payload.name;
            }
            await loadUsers();
            return true;
          } catch (ex) {
            err.textContent = ex.message;
            err.hidden = false;
            return false;
          } finally {
            btn.disabled = false;
            btn.textContent = label;
          }
        } },
      ],
    });

    form.addEventListener("submit", (e) => {
      e.preventDefault();
      m.box.querySelector(".modal-foot .btn.primary")?.click();
    });
  }

  function openResetPassword(u) {
    const err = h("div", { class: "error-box", hidden: true });
    const form = h("form", { class: "form-grid", novalidate: true },
      h("div", { class: "full" },
        field("Password baru", h("input", {
          name: "password", type: "password", required: true, minlength: 8,
          autocomplete: "new-password", placeholder: "Minimal 8 karakter",
        }), `Untuk pengguna ${u.username}. Sesi aktif pengguna akan diakhiri.`),
      ),
      h("div", { class: "full" }, err),
    );

    const m = modal({
      title: `Reset password — ${u.username}`,
      body: form,
      actions: [
        { label: "Batal", class: "ghost" },
        { label: "Reset password", class: "primary", onClick: async (e) => {
          const btn = e.currentTarget;
          if (!form.checkValidity()) { form.reportValidity(); return false; }
          err.hidden = true;
          const label = btn.textContent;
          btn.disabled = true;
          btn.textContent = "Memproses…";
          try {
            const d = formData(form);
            await api.post(`/api/users/${u.id}/password`, { password: d.password });
            toast(`Password ${u.username} direset`, "ok");
            return true;
          } catch (ex) {
            err.textContent = ex.message;
            err.hidden = false;
            return false;
          } finally {
            btn.disabled = false;
            btn.textContent = label;
          }
        } },
      ],
    });

    form.addEventListener("submit", (e) => {
      e.preventDefault();
      m.box.querySelector(".modal-foot .btn.primary")?.click();
    });
  }

  async function deleteUser(u) {
    const ok = await confirmDialog(
      `Hapus pengguna “${u.username}”? Sesi aktifnya akan diakhiri dan tindakan ini tidak bisa dibatalkan.`,
      { title: "Hapus pengguna" },
    );
    if (!ok) return;
    try {
      await api.del(`/api/users/${u.id}`);
      toast("Pengguna dihapus", "ok");
      await loadUsers();
    } catch (ex) {
      toast(ex.message, "err");
    }
  }

  function renderUsers(users) {
    usersBody.replaceChildren(table({
      columns: [
        { label: "Username", render: (u) => h("span", { class: "mono" }, u.username) },
        { label: "Nama", render: (u) => u.name || "—" },
        { label: "Role", render: (u) => h("span", { class: "chip" }, roleLabel(u.role)) },
        { label: "Status", render: (u) => (u.active ? badge("active", "Aktif") : badge("retired", "Nonaktif")) },
        { label: "Login terakhir", render: (u) => h("span", { class: "tiny" }, fmtDT(u.last_login_at ?? u.last_login)) },
        { label: "", cls: "num", render: (u) => {
          const self = u.id === state.user.id;
          return h("div", { class: "row-actions" },
            h("button", { class: "icon-btn", type: "button", title: "Edit pengguna", "aria-label": `Edit ${u.username}`, onclick: () => openEditUser(u) }, icon("edit")),
            h("button", { class: "icon-btn", type: "button", title: "Reset password", "aria-label": `Reset password ${u.username}`, onclick: () => openResetPassword(u) }, icon("refresh")),
            h("button", {
              class: "icon-btn", type: "button",
              title: self ? "Tidak bisa menghapus akun sendiri" : "Hapus pengguna",
              "aria-label": `Hapus ${u.username}`,
              disabled: self,
              onclick: () => { if (!self) deleteUser(u); },
            }, icon("trash")),
          );
        } },
      ],
      rows: users,
      empty: "Belum ada pengguna.",
    }));
  }

  async function loadUsers() {
    usersBody.replaceChildren(h("div", { class: "loading" }, "Memuat pengguna"));
    try {
      const d = await api.get("/api/users");
      renderUsers(Array.isArray(d.users) ? d.users : []);
    } catch (ex) {
      usersBody.replaceChildren(errorBox(ex.status === 403
        ? "Anda tidak memiliki akses untuk mengelola pengguna."
        : ex.message));
    }
  }

  const usersCard = h("div", { class: "card pad-0" },
    h("div", { class: "card-head", style: { padding: "16px 18px 12px", margin: 0 } },
      h("h3", {}, "Pengguna"),
      h("div", { class: "actions" },
        h("button", { class: "btn primary sm", type: "button", onclick: openCreateUser }, icon("plus"), "Tambah user"),
        h("button", { class: "btn sm ghost", type: "button", onclick: loadUsers }, icon("refresh"), "Muat ulang"),
      ),
    ),
    usersBody,
  );

  /* ── Password sendiri ─────────────────────────────────────────────────── */
  const pwErr = h("div", { class: "error-box", hidden: true });
  const pwForm = h("form", { class: "form-grid", novalidate: true },
    h("div", { class: "full" },
      field("Password saat ini", h("input", {
        name: "current_password", type: "password", required: true, autocomplete: "current-password",
      })),
    ),
    h("div", { class: "full" },
      field("Password baru", h("input", {
        name: "new_password", type: "password", required: true, minlength: 8,
        autocomplete: "new-password", placeholder: "Minimal 8 karakter",
      })),
    ),
    h("div", { class: "full" }, pwErr),
    h("div", { class: "form-actions full" },
      h("button", { class: "btn primary", type: "submit" }, "Ubah password"),
    ),
  );
  pwForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!pwForm.checkValidity()) { pwForm.reportValidity(); return; }
    const btn = pwForm.querySelector('button[type="submit"]');
    if (btn.disabled) return;
    pwErr.hidden = true;
    const label = btn.textContent;
    btn.disabled = true;
    btn.textContent = "Menyimpan…";
    try {
      const d = formData(pwForm);
      await api.post("/api/auth/password", {
        current_password: d.current_password,
        new_password: d.new_password,
      });
      pwForm.reset();
      toast("Password berhasil diubah", "ok");
    } catch (ex) {
      pwErr.textContent = ex.message;
      pwErr.hidden = false;
    } finally {
      btn.disabled = false;
      btn.textContent = label;
    }
  });

  const pwCard = h("div", { class: "card narrow" },
    h("div", { class: "card-head" }, h("h3", {}, "Password saya")),
    h("p", { class: "tiny", style: { marginBottom: "14px" } },
      `Masuk sebagai ${state.user.username}. Gunakan minimal 8 karakter.`),
    pwForm,
  );

  el.append(
    h("div", { class: "settings-stack" },
      h("div", { class: "settings-grid" }, orgCard, intCard, mapCard),
      usersCard,
      pwCard,
    ),
  );

  loadUsers();
}
