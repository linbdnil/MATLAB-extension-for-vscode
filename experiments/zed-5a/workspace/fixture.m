function result = fixture()
    localValue = 11;
    result = worker(localValue);
    % Unverified breakpoint control line.
end

function result = worker(input)
    localValue = input + 11;
    result = localValue;
end
