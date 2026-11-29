import bcrypt from "bcrypt";
export function hashPassword(rawPassword) {
    return bcrypt.hash(rawPassword, 10);
}
export function comparePassword(rawPassword, hash) {
    return bcrypt.compare(rawPassword, hash);
}
