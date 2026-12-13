// WS4 country reference and emergency-contact model tests.
//
// These are pure-model checks (no DOM, no HTTP): the bundled offline reference
// is internally consistent, lookups fail closed for anything that is not a
// real ISO code, an unknown-but-valid code renders no numbers, phone handling
// can never produce a non-tel href, and the record/role rules keep children
// read-only while letting them see the numbers they may need.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  COUNTRY_CODES,
  COUNTRY_REFERENCE,
  COUNTRY_CODE_RE,
  COUNTRY_REFERENCE_REVISION,
  EMERGENCY_CONTACT_KINDS,
  RecordError,
  SENSITIVE_FIELDS,
  authorizeMutation,
  countryReference,
  emergencyNumbers,
  isValidEmergencyPhone,
  isValidTimeZone,
  newRecord,
  normalizeCountryCode,
  toTelHref,
  validateEnvelope,
} from "../../web/travel/lib/core.js";

const DEVICE = "d_0123456789abcdef01234567";

function contact(fields = {}, deleted = false) {
  return newRecord({
    type: "emergency-contact",
    id: crypto.randomUUID(),
    fields: {
      kind: "family",
      name: "Mom",
      relationship: "Mom",
      phone: "+1 (242) 555-0100",
      notes: "Call first if we get separated.",
      primary: true,
      ...fields,
    },
    version: 1,
    updatedAt: 1_000,
    updatedBy: DEVICE,
    deleted,
  });
}

function trip(fields = {}) {
  return newRecord({
    type: "trip",
    id: crypto.randomUUID(),
    fields: { title: "Caribbean", destination: "Nassau", startDate: "2026-12-20", ...fields },
    version: 1,
    updatedAt: 1_000,
    updatedBy: DEVICE,
  });
}

test("the bundled country reference is internally consistent and offline-only", () => {
  assert.equal(COUNTRY_REFERENCE_REVISION, 1);
  assert.ok(COUNTRY_REFERENCE.length >= 15, "the reference covers the family's ports");
  assert.equal(COUNTRY_REFERENCE.length, COUNTRY_CODES.length);
  assert.ok(Object.isFrozen(COUNTRY_REFERENCE), "the reference is frozen");

  const seen = new Set();
  for (const entry of COUNTRY_REFERENCE) {
    assert.match(entry.iso2, /^[A-Z]{2}$/, "ISO 3166-1 alpha-2 code");
    assert.ok(!seen.has(entry.iso2), `duplicate country code ${entry.iso2}`);
    seen.add(entry.iso2);

    assert.ok(Object.isFrozen(entry), `${entry.iso2} is frozen`);
    assert.ok(entry.name.length > 1 && entry.name.length <= 60, `${entry.iso2} name is bounded`);
    assert.doesNotMatch(entry.name, /[<>]/, "no markup in reference names");
    assert.ok(entry.region.length > 1);
    assert.match(entry.dialCode, /^\+[0-9]{1,4}( [0-9]{1,4})?$/, `${entry.iso2} calling code`);
    assert.match(entry.currency, /^[A-Z]{3}$/, `${entry.iso2} currency`);
    assert.ok(["left", "right"].includes(entry.drivingSide), `${entry.iso2} driving side`);

    assert.ok(Array.isArray(entry.plugTypes) && entry.plugTypes.length >= 1, `${entry.iso2} plugs`);
    assert.ok(Object.isFrozen(entry.plugTypes));
    assert.equal(new Set(entry.plugTypes).size, entry.plugTypes.length);
    for (const plug of entry.plugTypes) assert.match(plug, /^[A-N]$/);

    assert.ok(Number.isInteger(entry.voltage) && entry.voltage >= 100 && entry.voltage <= 250);
    assert.ok(entry.timeZones.length >= 1, `${entry.iso2} time zones`);
    for (const zone of entry.timeZones) {
      assert.ok(isValidTimeZone(zone), `${entry.iso2}: ${zone} is an IANA zone`);
    }
    assert.ok(entry.languages.length >= 1);
    assert.equal(new Set(entry.languages).size, entry.languages.length);

    assert.ok(typeof entry.emergency.general === "string", `${entry.iso2} has a general number`);
    for (const number of Object.values(entry.emergency)) {
      assert.match(number, /^[0-9]{2,7}$/, `${entry.iso2}: emergency numbers are digits only`);
    }
    if (entry.note !== "") {
      assert.ok(entry.note.length <= 140);
      assert.doesNotMatch(entry.note, /[<>]/, "no markup in reference notes");
    }
    assert.doesNotMatch(JSON.stringify(entry), /https?:\/\/|javascript:/i, "reference data is not a URL source");
  }

  // Spot-check the ports this family actually visits.
  for (const code of ["US", "CA", "MX", "BS", "PR", "DO", "KY", "MT", "GB", "FR", "ES", "IT", "PT", "GR", "HR", "NL", "DE", "BE"]) {
    assert.ok(COUNTRY_CODES.includes(code), `reference includes ${code}`);
  }
  assert.equal(countryReference("US").emergency.general, "911");
  assert.equal(countryReference("GB").emergency.general, "999");
  assert.equal(countryReference("FR").emergency.general, "112");
  assert.equal(countryReference("MT").dialCode, "+356");
  assert.equal(countryReference("BS").drivingSide, "left");
});

test("country lookup normalizes case and fails closed for unknown or hostile keys", () => {
  assert.equal(normalizeCountryCode("bs"), "BS");
  assert.equal(normalizeCountryCode("  Fr "), "FR");
  assert.equal(normalizeCountryCode("US\n"), "US");
  assert.equal(normalizeCountryCode("bsa"), null);
  assert.equal(normalizeCountryCode("b1"), null);
  assert.equal(normalizeCountryCode(42), null);
  assert.equal(normalizeCountryCode(null), null);

  assert.equal(countryReference("bs").name, "Bahamas");
  assert.equal(countryReference("ZZ"), null, "an unknown but well-shaped code has no reference");
  for (const hostile of ["__proto__", "constructor", "toString", "hasOwnProperty", "<x>", "", null, undefined, 0, {}, []]) {
    assert.equal(countryReference(hostile), null, `must not resolve ${String(hostile)}`);
  }
  assert.equal(Object.getPrototypeOf(countryReference("US")), Object.prototype, "a real entry, not a prototype");

  // Frozen data cannot be mutated through the exported reference.
  assert.throws(() => {
    COUNTRY_REFERENCE[0].name = "Hacked";
  }, TypeError);
  assert.throws(() => {
    COUNTRY_REFERENCE[0].emergency.general = "000";
  }, TypeError);
});

test("emergency call rows only contain validated digits", () => {
  const rows = emergencyNumbers(countryReference("FR"));
  assert.deepEqual(rows.map((row) => [row.key, row.number, row.tel]), [
    ["general", "112", "tel:112"],
    ["police", "17", "tel:17"],
    ["ambulance", "15", "tel:15"],
    ["fire", "18", "tel:18"],
  ]);

  assert.deepEqual(emergencyNumbers(null), []);
  assert.deepEqual(emergencyNumbers({}), []);
  assert.deepEqual(emergencyNumbers({ emergency: null }), []);
  assert.deepEqual(emergencyNumbers({ emergency: { general: "911" } }), [
    { key: "general", label: "Emergency", number: "911", tel: "tel:911" },
  ]);
  assert.deepEqual(
    emergencyNumbers({ emergency: { general: "911", police: "javascript:alert(1)", fire: "999" } }).map((row) => row.number),
    ["911", "999"],
    "a malformed number is dropped, never rendered"
  );
});

test("phone values validate and a tel href can never be a script URL", () => {
  for (const good of ["+1 (242) 555-0100", "911", "17", "1-242-555-0100", "+44 20 7946 0958", "555 0100"]) {
    assert.ok(isValidEmergencyPhone(good), good);
    assert.match(toTelHref(good), /^tel:\+?[0-9]+$/, good);
  }
  assert.equal(toTelHref("+1 (242) 555-0100"), "tel:+12425550100");
  assert.equal(toTelHref("911"), "tel:911");
  assert.equal(toTelHref("17"), "tel:17");
  assert.equal(toTelHref(" 1-242-555-0100 "), "tel:12425550100");

  for (const bad of [
    "javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "tel:+123",
    "call me",
    "<script>",
    "",
    "1",
    "+",
    null,
    undefined,
    911,
    "1".repeat(40),
  ]) {
    assert.equal(isValidEmergencyPhone(bad), false, `rejects ${String(bad)}`);
    assert.equal(toTelHref(bad), null, `no href for ${String(bad)}`);
  }
});

test("a trip accepts an ISO-shaped country code but the reference fails closed for unknown codes", () => {
  assert.doesNotThrow(() => validateEnvelope(trip({ countryCode: "BS" })));
  assert.doesNotThrow(() => validateEnvelope(trip({ countryCode: "" })));
  assert.doesNotThrow(() => validateEnvelope(trip({ countryCode: undefined })));
  // Forward compatible: a newer device may know a country this build does not.
  assert.doesNotThrow(() => validateEnvelope(trip({ countryCode: "ZZ" })));
  assert.equal(countryReference("ZZ"), null);

  for (const bad of ["bs", "USA", "B1", "<x>", "B S", 42, {}]) {
    assert.throws(
      () => validateEnvelope(trip({ countryCode: bad })),
      (err) => err instanceof RecordError && ["invalid_country_code", "invalid_fields"].includes(err.reason),
      `rejects countryCode ${String(bad)}`
    );
  }
  assert.equal(COUNTRY_CODE_RE.test("BS"), true);
  assert.equal(COUNTRY_CODE_RE.test("Bs"), false);
});

test("emergency contacts validate, round-trip and are family-shared (not redacted)", () => {
  const record = contact();
  assert.doesNotThrow(() => validateEnvelope(record));
  assert.equal(record.fields.phone, "+1 (242) 555-0100");
  assert.equal(SENSITIVE_FIELDS["emergency-contact"], undefined, "a child must be able to read a number to call");

  assert.throws(
    () => validateEnvelope(contact({ name: "" })),
    (err) => err instanceof RecordError && err.reason === "invalid_fields"
  );
  assert.throws(
    () => validateEnvelope(contact({ kind: "alien" })),
    (err) => err instanceof RecordError && err.reason === "invalid_fields"
  );
  assert.throws(
    () => validateEnvelope(contact({ phone: "javascript:alert(1)" })),
    (err) => err instanceof RecordError && err.reason === "invalid_fields"
  );
  assert.throws(
    () => validateEnvelope(contact({ phone: "" })),
    (err) => err instanceof RecordError && err.reason === "invalid_fields"
  );
  assert.throws(
    () => validateEnvelope(contact({ primary: "yes" })),
    (err) => err instanceof RecordError && err.reason === "invalid_fields"
  );
  assert.throws(
    () => validateEnvelope(contact({ notes: "x".repeat(501) })),
    (err) => err instanceof RecordError && err.reason === "invalid_fields"
  );
  assert.throws(
    () => validateEnvelope(contact({ name: "x".repeat(81) })),
    (err) => err instanceof RecordError && err.reason === "invalid_fields"
  );
  assert.deepEqual(EMERGENCY_CONTACT_KINDS, ["family", "medical", "insurance", "embassy", "other"]);
});

test("children can read emergency contacts but every mutation is refused", () => {
  const record = contact();
  assert.deepEqual(authorizeMutation(record, "parent", null), { ok: true });

  assert.deepEqual(authorizeMutation(record, "child", null), { ok: false, reason: "role_forbidden" });
  assert.deepEqual(authorizeMutation(contact({}, true), "child", null), { ok: false, reason: "role_forbidden" });
  assert.deepEqual(authorizeMutation(record, "child", record), { ok: false, reason: "role_forbidden" });
  assert.deepEqual(authorizeMutation(record, null, null), { ok: false, reason: "role_forbidden" });
});
