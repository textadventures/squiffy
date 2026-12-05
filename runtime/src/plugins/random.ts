import { PluginHost, SquiffyPlugin } from "../types.plugins.js";
import Handlebars from "handlebars";
import type { HelperOptions, SafeString } from "handlebars";

export function RandomPlugin() : SquiffyPlugin {
    return {
        name: "random",
        init(squiffy: PluginHost) {
            // From an array, {{random (array "a" "b")}}, or from the items themselves,
            // {{random "a" "b"}}, which is easy to write by mistake for the first (#720)
            squiffy.registerHelper("random", (...args: unknown[]) => {
                const options = args.pop() as HelperOptions;
                const items = (args.length == 1 && Array.isArray(args[0]) ? args[0] : args) as (string | SafeString)[];
                const stringItems = items.map(i => i.toString());
                const randomIndex = Math.floor(Math.random() * stringItems.length);
                const item = stringItems[randomIndex];

                const attribute = options.hash.set as string || "";
                if (attribute) {
                    squiffy.set(attribute, item);
                }
                return new Handlebars.SafeString(item);
            });
        }
    };
}
