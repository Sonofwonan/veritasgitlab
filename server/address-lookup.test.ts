import assert from "node:assert/strict";
import test from "node:test";
import {
  currencyToDefaultCountryIso,
  looksLikeFullAddress,
  mergeSuggestionWithPastedUnit,
  parsePastedAddress,
  pickBestAddressMatch,
  resolveCountryIsoCode,
  type AddressSuggestion,
} from "@shared/address-lookup";
import { mapNominatimResults, mapPhotonFeatures } from "./address-lookup";

test("resolveCountryIsoCode handles ISO codes, country names, aliases, and currency fallback", () => {
  assert.equal(resolveCountryIsoCode("Canada"), "CA");
  assert.equal(resolveCountryIsoCode("CA"), "CA");
  assert.equal(resolveCountryIsoCode("United States"), "US");
  assert.equal(resolveCountryIsoCode("USA"), "US");
  assert.equal(resolveCountryIsoCode("UK"), "GB");
  assert.equal(resolveCountryIsoCode("Domestic", "USD"), "US");
  assert.equal(resolveCountryIsoCode("Domestic", "GBP"), "GB");
  assert.equal(currencyToDefaultCountryIso("CAD"), "CA");
});

test("looksLikeFullAddress detects multi-part pasted addresses vs short street typing", () => {
  assert.equal(looksLikeFullAddress("200 Bay"), false);
  assert.equal(looksLikeFullAddress("350 Fifth Avenue, New York, NY 10118"), true);
  assert.equal(looksLikeFullAddress("200 Bay Street Toronto M5J 2J2"), true);
});

test("parsePastedAddress parses US, Canadian, UK, and European pasted addresses cleanly", () => {
  const us = parsePastedAddress("350 Fifth Avenue, Suite 4000, New York, NY 10118, USA", "United States");
  assert.equal(us.line1, "350 Fifth Avenue");
  assert.equal(us.line2, "Suite 4000");
  assert.equal(us.city, "New York");
  assert.equal(us.region, "NY");
  assert.equal(us.postalCode, "10118");
  assert.equal(us.countryCode, "US");

  const ca = parsePastedAddress("200 Bay Street, Suite 1400, Toronto, ON M5J 2J2, Canada", "Canada");
  assert.equal(ca.line1, "200 Bay Street");
  assert.equal(ca.line2, "Suite 1400");
  assert.equal(ca.city, "Toronto");
  assert.equal(ca.region, "ON");
  assert.equal(ca.postalCode, "M5J 2J2");
  assert.equal(ca.countryCode, "CA");

  const uk = parsePastedAddress("1 Canada Square, London E14 5AB, United Kingdom", "GB");
  assert.equal(uk.line1, "1 Canada Square");
  assert.equal(uk.city, "London");
  assert.equal(uk.postalCode, "E14 5AB");
  assert.equal(uk.countryCode, "GB");
});

test("mapPhotonFeatures filters strictly by country and normalizes fields", () => {
  const mapped = mapPhotonFeatures(
    [
      {
        properties: {
          osm_id: 1,
          housenumber: "200",
          street: "Bay Street",
          city: "Toronto",
          state: "Ontario",
          postcode: "M5J 2J2",
          countrycode: "CA",
          country: "Canada",
        },
      },
      {
        properties: {
          osm_id: 2,
          housenumber: "200",
          street: "Bay Street",
          city: "Savannah",
          state: "Georgia",
          postcode: "31401",
          countrycode: "US",
          country: "United States",
        },
      },
    ],
    "CA",
  );

  assert.equal(mapped.length, 1);
  assert.equal(mapped[0].line1, "200 Bay Street");
  assert.equal(mapped[0].city, "Toronto");
  assert.equal(mapped[0].region, "Ontario");
  assert.equal(mapped[0].postalCode, "M5J 2J2");
  assert.equal(mapped[0].countryCode, "CA");
});

test("mapNominatimResults normalizes Nominatim addressdetails payloads", () => {
  const mapped = mapNominatimResults(
    [
      {
        place_id: 101,
        address: {
          house_number: "350",
          road: "Fifth Avenue",
          city: "New York",
          state: "New York",
          postcode: "10118",
          country_code: "us",
          country: "United States",
        },
      },
    ],
    "US",
  );

  assert.equal(mapped.length, 1);
  assert.equal(mapped[0].line1, "350 Fifth Avenue");
  assert.equal(mapped[0].city, "New York");
  assert.equal(mapped[0].region, "New York");
  assert.equal(mapped[0].postalCode, "10118");
  assert.equal(mapped[0].source, "nominatim");
});

test("pickBestAddressMatch and mergeSuggestionWithPastedUnit preserve pasted apartment/suite", () => {
  const suggestions: AddressSuggestion[] = [
    {
      id: "1",
      displayLabel: "100 Bay Street, Toronto, Ontario, M5X 1A9, Canada",
      line1: "100 Bay Street",
      line2: "",
      city: "Toronto",
      region: "Ontario",
      postalCode: "M5X 1A9",
      countryCode: "CA",
      countryName: "Canada",
      source: "photon",
    },
    {
      id: "2",
      displayLabel: "200 Bay Street, Toronto, Ontario, M5J 2J2, Canada",
      line1: "200 Bay Street",
      line2: "",
      city: "Toronto",
      region: "Ontario",
      postalCode: "M5J 2J2",
      countryCode: "CA",
      countryName: "Canada",
      source: "photon",
    },
  ];
  const raw = "200 Bay Street, Suite 1400, Toronto, ON M5J 2J2";
  const parsed = parsePastedAddress(raw, "CA");
  const best = pickBestAddressMatch(raw, suggestions, parsed);
  assert.ok(best);
  assert.equal(best.id, "2");

  const merged = mergeSuggestionWithPastedUnit(best, parsed.line2);
  assert.equal(merged.line1, "200 Bay Street");
  assert.equal(merged.line2, "Suite 1400");
  assert.equal(merged.postalCode, "M5J 2J2");
});
