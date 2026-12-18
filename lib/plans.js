"use strict";

const { createHmac, randomUUID, timingSafeEqual } = require("node:crypto");
const { HttpError } = require("./forecast.js");

const COOKIE_NAME = "breathe_go_session";
const UUID = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i;
const COLUMNS = "id,activity,location_name,latitude,longitude,timezone,starts_at,weather_snapshot,created_at";

function signature(id, secret) {
  return createHmac("sha256", secret).update(id).digest("base64url");
}

function getOwner(req, res, secret, secure) {
  if (typeof secret !== "string" || secret.length < 32) throw new HttpError(503, "Saved plans are not configured yet.");
  const token = req.headers.cookie?.split(";").map(part => part.trim()).find(part => part.startsWith(COOKIE_NAME + "="))?.slice(COOKIE_NAME.length + 1);
  const [id, sign, extra] = (token ?? "").split(".");
  if (UUID.test(id) && /^[\w-]{43}$/.test(sign) && extra === undefined) {
    if (timingSafeEqual(Buffer.from(sign), Buffer.from(signature(id, secret)))) return id;
  }
  const owner = randomUUID();
  res.cookie(COOKIE_NAME, `${owner}.${signature(owner, secret)}`, {
    httpOnly: true, sameSite: "lax", secure, path: "/", maxAge: 180 * 24 * 60 * 60 * 1000
  });
  return owner;
}

function createPlanStore(client) {
  async function query(builder) {
    let response;
    try { response = await builder; }
    catch { throw new HttpError(503, "plans are temporarily unavailable"); }
    if (response.error) throw new HttpError(503, "plans are temporarily unavailable");
    return response.data;
  }
  return {
    list(owner) {
      return query(client.from("saved_plans").select(COLUMNS).eq("owner_id", owner).order("starts_at").limit(100));
    },
    create(owner, plan) {
      return query(client.from("saved_plans").insert({ ...plan, owner_id: owner }).select(COLUMNS).single());
    },
    async remove(owner, id) {
      const data = await query(client.from("saved_plans").delete().eq("owner_id", owner).eq("id", id).select("id"));
      return data.length > 0;
    }
  };
}

module.exports = { getOwner, createPlanStore, UUID };
